import {
  type AICompletionRequest,
  type AICompletionResponse,
  type AIConnectionTestResult,
  type AIProviderCapabilities,
  type AIProviderConfig,
  type AIProviderStatus,
  NovaProviderError,
  type NovaStreamEvent,
} from "../../src/core/ai/contracts.js";
import { readConfiguredCredential } from "../env.js";
import { normalizeHttpError, normalizeThrownError } from "../errors.js";
import { fetchWithTimeout } from "../fetchWithTimeout.js";
import type { AIProviderServerAdapter, GatewayRuntimeContext } from "../registry.js";
import { readSseFrames } from "./streamParser.js";

const DEFAULT_BASE_URL = "https://api.openai.com/v1";

function resolveBaseUrl(
  override: string | undefined,
  env: Record<string, string | undefined>
): string {
  const raw = (override?.trim() || env.OPENAI_BASE_URL?.trim() || DEFAULT_BASE_URL);
  return raw.replace(/\/+$/, "");
}

function requireKey(env: Record<string, string | undefined>): string {
  const key = readConfiguredCredential("OPENAI_API_KEY", env);
  if (!key) {
    throw new NovaProviderError({
      category: "missing_credential",
      providerId: "openai",
      retryable: false,
      message:
        "OPENAI_API_KEY is not configured in the local gateway environment. Add it to .env and restart the gateway.",
    });
  }
  return key;
}

export class OpenAIAdapter implements AIProviderServerAdapter {
  public readonly id = "openai";
  public readonly name = "OpenAI";
  public readonly kind = "openai" as const;
  public readonly defaultModels = [
    "gpt-4.1",
    "gpt-4.1-mini",
    "gpt-4o-mini",
    "o4-mini",
  ] as const;
  public readonly defaultBaseUrl = DEFAULT_BASE_URL;
  public readonly credentialEnvVar = "OPENAI_API_KEY";
  public readonly capabilities: AIProviderCapabilities = {
    streaming: true,
    toolCalling: true,
    structuredOutput: true,
    vision: true,
    localExecution: false,
    requiresApiKey: true,
    supportsCustomEndpoint: true,
    supportsModelDiscovery: true,
    maxContextTokens: 128_000,
    notes:
      "Uses OpenAI Chat Completions API via local Node gateway. Subject to OpenAI usage billing and rate limits.",
  };

  public getStatus(ctx: GatewayRuntimeContext): AIProviderStatus {
    const configured = Boolean(readConfiguredCredential("OPENAI_API_KEY", ctx.env));
    return {
      providerId: this.id,
      availability: configured ? "ready" : "unconfigured",
      credentialConfigured: configured,
      credentialEnvVar: this.credentialEnvVar,
      summary: configured
        ? "Credential configured in gateway environment"
        : "Set OPENAI_API_KEY in gateway .env to enable",
    };
  }

  public async testConnection(
    config: AIProviderConfig,
    ctx: GatewayRuntimeContext,
    signal?: AbortSignal
  ): Promise<AIConnectionTestResult> {
    const started = Date.now();
    const checkedAt = new Date().toISOString();
    try {
      const apiKey = requireKey(ctx.env);
      const baseUrl = resolveBaseUrl(config.baseUrl, ctx.env);
      const res = await fetchWithTimeout(
        `${baseUrl}/models`,
        {
          method: "GET",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            Accept: "application/json",
          },
        },
        {
          providerId: this.id,
          timeoutMs: config.timeoutMs ?? 15_000,
          signal,
          fetchImpl: ctx.fetchImpl,
        }
      );

      if (!res.ok) {
        const body = await res.text();
        const err = normalizeHttpError(this.id, res.status, body, ctx.env);
        return {
          ok: false,
          providerId: this.id,
          availability:
            err.category === "authentication_error" ? "unconfigured" : "unavailable",
          message: err.message,
          latencyMs: Date.now() - started,
          error: err.toJSON(),
          checkedAt,
        };
      }

      const json = (await res.json()) as { data?: Array<{ id?: string }> };
      const discovered = (json.data ?? [])
        .map((m) => m.id)
        .filter((id): id is string => typeof id === "string")
        .slice(0, 25);

      return {
        ok: true,
        providerId: this.id,
        availability: "ready",
        message: `Connected to OpenAI (${discovered.length} models listed).`,
        latencyMs: Date.now() - started,
        discoveredModels: discovered,
        checkedAt,
      };
    } catch (err) {
      const normalized = normalizeThrownError(this.id, err, ctx.env);
      return {
        ok: false,
        providerId: this.id,
        availability:
          normalized.category === "missing_credential" ? "unconfigured" : "unavailable",
        message: normalized.message,
        latencyMs: Date.now() - started,
        error: normalized.toJSON(),
        checkedAt,
      };
    }
  }

  public async generate(
    request: AICompletionRequest,
    ctx: GatewayRuntimeContext,
    signal?: AbortSignal
  ): Promise<AICompletionResponse> {
    const started = Date.now();
    try {
      const apiKey = requireKey(ctx.env);
      const baseUrl = resolveBaseUrl(request.baseUrl, ctx.env);
      const res = await fetchWithTimeout(
        `${baseUrl}/chat/completions`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: request.model,
            messages: request.messages,
            temperature: request.temperature,
            max_tokens: request.maxTokens,
            stream: false,
          }),
        },
        {
          providerId: this.id,
          timeoutMs: request.timeoutMs,
          signal,
          fetchImpl: ctx.fetchImpl,
        }
      );

      if (!res.ok) {
        const body = await res.text();
        throw normalizeHttpError(this.id, res.status, body, ctx.env);
      }

      const json = (await res.json()) as {
        model?: string;
        choices?: Array<{
          message?: { content?: string };
          finish_reason?: string;
        }>;
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          total_tokens?: number;
        };
      };

      const content = json.choices?.[0]?.message?.content ?? "";
      return {
        providerId: this.id,
        model: json.model ?? request.model,
        content,
        finishReason: json.choices?.[0]?.finish_reason,
        usage: json.usage
          ? {
              inputTokens: json.usage.prompt_tokens,
              outputTokens: json.usage.completion_tokens,
              totalTokens: json.usage.total_tokens,
            }
          : undefined,
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      throw normalizeThrownError(this.id, err, ctx.env);
    }
  }

  public async stream(
    request: AICompletionRequest,
    ctx: GatewayRuntimeContext,
    onEvent: (event: NovaStreamEvent) => void,
    signal?: AbortSignal
  ): Promise<void> {
    const started = Date.now();
    try {
      const apiKey = requireKey(ctx.env);
      const baseUrl = resolveBaseUrl(request.baseUrl, ctx.env);
      const res = await fetchWithTimeout(
        `${baseUrl}/chat/completions`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            Accept: "text/event-stream",
          },
          body: JSON.stringify({
            model: request.model,
            messages: request.messages,
            temperature: request.temperature,
            max_tokens: request.maxTokens,
            stream: true,
          }),
        },
        {
          providerId: this.id,
          timeoutMs: request.timeoutMs,
          signal,
          fetchImpl: ctx.fetchImpl,
        }
      );

      if (!res.ok) {
        const body = await res.text();
        throw normalizeHttpError(this.id, res.status, body, ctx.env);
      }
      if (!res.body) {
        throw new NovaProviderError({
          category: "streaming_error",
          providerId: this.id,
          retryable: true,
          message: "OpenAI returned an empty stream body.",
        });
      }

      onEvent({
        type: "start",
        providerId: this.id,
        model: request.model,
        startedAt: new Date().toISOString(),
      });

      let fullContent = "";
      let finishReason: string | undefined;

      for await (const frame of readSseFrames(res.body, signal)) {
        if (frame.data === "[DONE]") break;
        let parsed: {
          choices?: Array<{
            delta?: { content?: string };
            finish_reason?: string | null;
          }>;
        };
        try {
          parsed = JSON.parse(frame.data) as typeof parsed;
        } catch {
          throw new NovaProviderError({
            category: "streaming_error",
            providerId: this.id,
            retryable: false,
            message: "Received malformed SSE JSON chunk from OpenAI.",
          });
        }
        const delta = parsed.choices?.[0]?.delta?.content;
        if (delta) {
          fullContent += delta;
          onEvent({ type: "delta", providerId: this.id, content: delta });
        }
        if (parsed.choices?.[0]?.finish_reason) {
          finishReason = parsed.choices[0].finish_reason;
        }
      }

      if (!signal?.aborted) {
        onEvent({
          type: "done",
          providerId: this.id,
          model: request.model,
          content: fullContent,
          finishReason,
          latencyMs: Date.now() - started,
        });
      }
    } catch (err) {
      const normalized = normalizeThrownError(this.id, err, ctx.env);
      onEvent({ type: "error", providerId: this.id, error: normalized.toJSON() });
    }
  }
}
