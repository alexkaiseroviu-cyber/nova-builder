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

const DEFAULT_BASE_URL = "https://api.anthropic.com";
const ANTHROPIC_VERSION = "2023-06-01";

function resolveBaseUrl(
  override: string | undefined,
  env: Record<string, string | undefined>
): string {
  const raw = override?.trim() || env.ANTHROPIC_BASE_URL?.trim() || DEFAULT_BASE_URL;
  return raw.replace(/\/+$/, "");
}

function requireKey(env: Record<string, string | undefined>): string {
  const key = readConfiguredCredential("ANTHROPIC_API_KEY", env);
  if (!key) {
    throw new NovaProviderError({
      category: "missing_credential",
      providerId: "anthropic",
      retryable: false,
      message:
        "ANTHROPIC_API_KEY is not configured in the local gateway environment. Add it to .env and restart the gateway.",
    });
  }
  return key;
}

function splitSystemAndMessages(request: AICompletionRequest): {
  system?: string;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
} {
  const systemParts: string[] = [];
  const messages: Array<{ role: "user" | "assistant"; content: string }> = [];
  for (const m of request.messages) {
    if (m.role === "system") {
      systemParts.push(m.content);
    } else {
      messages.push({ role: m.role, content: m.content });
    }
  }
  return {
    system: systemParts.length > 0 ? systemParts.join("\n\n") : undefined,
    messages,
  };
}

export class AnthropicAdapter implements AIProviderServerAdapter {
  public readonly id = "anthropic";
  public readonly name = "Anthropic";
  public readonly kind = "anthropic" as const;
  public readonly defaultModels = [
    "claude-sonnet-4-5",
    "claude-haiku-4-5",
    "claude-3-7-sonnet-latest",
  ] as const;
  public readonly defaultBaseUrl = DEFAULT_BASE_URL;
  public readonly credentialEnvVar = "ANTHROPIC_API_KEY";
  public readonly capabilities: AIProviderCapabilities = {
    streaming: true,
    toolCalling: true,
    structuredOutput: true,
    vision: true,
    localExecution: false,
    requiresApiKey: true,
    supportsCustomEndpoint: true,
    supportsModelDiscovery: false,
    maxContextTokens: 200_000,
    notes:
      "Uses Anthropic Messages API via local Node gateway. Subject to Anthropic billing and rate limits.",
  };

  public getStatus(ctx: GatewayRuntimeContext): AIProviderStatus {
    const configured = Boolean(
      readConfiguredCredential("ANTHROPIC_API_KEY", ctx.env)
    );
    return {
      providerId: this.id,
      availability: configured ? "ready" : "unconfigured",
      credentialConfigured: configured,
      credentialEnvVar: this.credentialEnvVar,
      summary: configured
        ? "Credential configured in gateway environment"
        : "Set ANTHROPIC_API_KEY in gateway .env to enable",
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
        `${baseUrl}/v1/models`,
        {
          method: "GET",
          headers: {
            "x-api-key": apiKey,
            "anthropic-version": ANTHROPIC_VERSION,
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
        message: `Connected to Anthropic (${discovered.length} models listed).`,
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
      const { system, messages } = splitSystemAndMessages(request);

      const res = await fetchWithTimeout(
        `${baseUrl}/v1/messages`,
        {
          method: "POST",
          headers: {
            "x-api-key": apiKey,
            "anthropic-version": ANTHROPIC_VERSION,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: request.model,
            max_tokens: request.maxTokens ?? 1024,
            temperature: request.temperature,
            system,
            messages,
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
        stop_reason?: string;
        content?: Array<{ type?: string; text?: string }>;
        usage?: { input_tokens?: number; output_tokens?: number };
      };

      const content = (json.content ?? [])
        .filter((c) => c.type === "text" && typeof c.text === "string")
        .map((c) => c.text)
        .join("");

      return {
        providerId: this.id,
        model: json.model ?? request.model,
        content,
        finishReason: json.stop_reason,
        usage: json.usage
          ? {
              inputTokens: json.usage.input_tokens,
              outputTokens: json.usage.output_tokens,
              totalTokens:
                (json.usage.input_tokens ?? 0) + (json.usage.output_tokens ?? 0),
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
      const { system, messages } = splitSystemAndMessages(request);

      const res = await fetchWithTimeout(
        `${baseUrl}/v1/messages`,
        {
          method: "POST",
          headers: {
            "x-api-key": apiKey,
            "anthropic-version": ANTHROPIC_VERSION,
            "Content-Type": "application/json",
            Accept: "text/event-stream",
          },
          body: JSON.stringify({
            model: request.model,
            max_tokens: request.maxTokens ?? 1024,
            temperature: request.temperature,
            system,
            messages,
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
          message: "Anthropic returned an empty stream body.",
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
        let parsed: {
          type?: string;
          delta?: { type?: string; text?: string; stop_reason?: string };
          error?: { message?: string };
        };
        try {
          parsed = JSON.parse(frame.data) as typeof parsed;
        } catch {
          throw new NovaProviderError({
            category: "streaming_error",
            providerId: this.id,
            retryable: false,
            message: "Received malformed SSE JSON chunk from Anthropic.",
          });
        }

        if (parsed.type === "error") {
          throw new NovaProviderError({
            category: "streaming_error",
            providerId: this.id,
            retryable: true,
            message: parsed.error?.message || "Anthropic stream reported an error.",
          });
        }
        if (
          parsed.type === "content_block_delta" &&
          parsed.delta?.type === "text_delta" &&
          parsed.delta.text
        ) {
          fullContent += parsed.delta.text;
          onEvent({
            type: "delta",
            providerId: this.id,
            content: parsed.delta.text,
          });
        }
        if (parsed.type === "message_delta" && parsed.delta?.stop_reason) {
          finishReason = parsed.delta.stop_reason;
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
