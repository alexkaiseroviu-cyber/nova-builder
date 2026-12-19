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

const DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com";

function resolveBaseUrl(
  override: string | undefined,
  env: Record<string, string | undefined>
): string {
  const raw = override?.trim() || env.GEMINI_BASE_URL?.trim() || DEFAULT_BASE_URL;
  return raw.replace(/\/+$/, "");
}

function requireKey(env: Record<string, string | undefined>): string {
  const key = readConfiguredCredential("GEMINI_API_KEY", env);
  if (!key) {
    throw new NovaProviderError({
      category: "missing_credential",
      providerId: "gemini",
      retryable: false,
      message:
        "GEMINI_API_KEY is not configured in the local gateway environment. Add it to .env and restart the gateway.",
    });
  }
  return key;
}

function buildGeminiPayload(request: AICompletionRequest) {
  const systemTexts: string[] = [];
  const contents: Array<{ role: "user" | "model"; parts: Array<{ text: string }> }> = [];

  for (const m of request.messages) {
    if (m.role === "system") {
      systemTexts.push(m.content);
    } else {
      contents.push({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content }],
      });
    }
  }

  return {
    systemInstruction:
      systemTexts.length > 0
        ? { parts: [{ text: systemTexts.join("\n\n") }] }
        : undefined,
    contents,
    generationConfig: {
      temperature: request.temperature,
      maxOutputTokens: request.maxTokens,
    },
  };
}

export class GeminiAdapter implements AIProviderServerAdapter {
  public readonly id = "gemini";
  public readonly name = "Google Gemini";
  public readonly kind = "gemini" as const;
  public readonly defaultModels = [
    "gemini-2.5-flash",
    "gemini-2.5-pro",
    "gemini-2.0-flash",
  ] as const;
  public readonly defaultBaseUrl = DEFAULT_BASE_URL;
  public readonly credentialEnvVar = "GEMINI_API_KEY";
  public readonly capabilities: AIProviderCapabilities = {
    streaming: true,
    toolCalling: true,
    structuredOutput: true,
    vision: true,
    localExecution: false,
    requiresApiKey: true,
    supportsCustomEndpoint: true,
    supportsModelDiscovery: true,
    maxContextTokens: 1_000_000,
    notes:
      "Uses Google Gemini REST API with x-goog-api-key header (never in URLs). Subject to Google AI quotas and billing.",
  };

  public getStatus(ctx: GatewayRuntimeContext): AIProviderStatus {
    const configured = Boolean(readConfiguredCredential("GEMINI_API_KEY", ctx.env));
    return {
      providerId: this.id,
      availability: configured ? "ready" : "unconfigured",
      credentialConfigured: configured,
      credentialEnvVar: this.credentialEnvVar,
      summary: configured
        ? "Credential configured in gateway environment"
        : "Set GEMINI_API_KEY in gateway .env to enable",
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
        `${baseUrl}/v1beta/models`,
        {
          method: "GET",
          headers: {
            "x-goog-api-key": apiKey,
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

      const json = (await res.json()) as {
        models?: Array<{ name?: string }>;
      };
      const discovered = (json.models ?? [])
        .map((m) => m.name?.replace(/^models\//, ""))
        .filter((id): id is string => typeof id === "string")
        .slice(0, 25);

      return {
        ok: true,
        providerId: this.id,
        availability: "ready",
        message: `Connected to Google Gemini (${discovered.length} models listed).`,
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
      const modelPath = encodeURIComponent(request.model);

      const res = await fetchWithTimeout(
        `${baseUrl}/v1beta/models/${modelPath}:generateContent`,
        {
          method: "POST",
          headers: {
            "x-goog-api-key": apiKey,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(buildGeminiPayload(request)),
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
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string }> };
          finishReason?: string;
        }>;
        usageMetadata?: {
          promptTokenCount?: number;
          candidatesTokenCount?: number;
          totalTokenCount?: number;
        };
      };

      const content = (json.candidates?.[0]?.content?.parts ?? [])
        .map((p) => p.text ?? "")
        .join("");

      return {
        providerId: this.id,
        model: request.model,
        content,
        finishReason: json.candidates?.[0]?.finishReason,
        usage: json.usageMetadata
          ? {
              inputTokens: json.usageMetadata.promptTokenCount,
              outputTokens: json.usageMetadata.candidatesTokenCount,
              totalTokens: json.usageMetadata.totalTokenCount,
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
      const modelPath = encodeURIComponent(request.model);

      const res = await fetchWithTimeout(
        `${baseUrl}/v1beta/models/${modelPath}:streamGenerateContent?alt=sse`,
        {
          method: "POST",
          headers: {
            "x-goog-api-key": apiKey,
            "Content-Type": "application/json",
            Accept: "text/event-stream",
          },
          body: JSON.stringify(buildGeminiPayload(request)),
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
          message: "Gemini returned an empty stream body.",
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
          candidates?: Array<{
            content?: { parts?: Array<{ text?: string }> };
            finishReason?: string;
          }>;
        };
        try {
          parsed = JSON.parse(frame.data) as typeof parsed;
        } catch {
          throw new NovaProviderError({
            category: "streaming_error",
            providerId: this.id,
            retryable: false,
            message: "Received malformed SSE JSON chunk from Google Gemini.",
          });
        }
        const delta = (parsed.candidates?.[0]?.content?.parts ?? [])
          .map((p) => p.text ?? "")
          .join("");
        if (delta) {
          fullContent += delta;
          onEvent({ type: "delta", providerId: this.id, content: delta });
        }
        if (parsed.candidates?.[0]?.finishReason) {
          finishReason = parsed.candidates[0].finishReason;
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
