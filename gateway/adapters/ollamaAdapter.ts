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
import { normalizeHttpError, normalizeThrownError } from "../errors.js";
import { fetchWithTimeout } from "../fetchWithTimeout.js";
import type { AIProviderServerAdapter, GatewayRuntimeContext } from "../registry.js";
import { readNdjsonLines } from "./streamParser.js";

const DEFAULT_BASE_URL = "http://127.0.0.1:11434";

function resolveBaseUrl(
  override: string | undefined,
  env: Record<string, string | undefined>
): string {
  const raw = override?.trim() || env.OLLAMA_BASE_URL?.trim() || DEFAULT_BASE_URL;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new NovaProviderError({
      category: "configuration_error",
      providerId: "ollama",
      retryable: false,
      message: `Invalid Ollama endpoint URL "${raw}".`,
    });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new NovaProviderError({
      category: "configuration_error",
      providerId: "ollama",
      retryable: false,
      message: `Unsupported protocol "${parsed.protocol}" for Ollama endpoint.`,
    });
  }
  return raw.replace(/\/+$/, "");
}

export class OllamaAdapter implements AIProviderServerAdapter {
  public readonly id = "ollama";
  public readonly name = "Ollama / Local Inference";
  public readonly kind = "ollama" as const;
  public readonly defaultModels = [
    "qwen2.5-coder:7b",
    "llama3.2:latest",
    "deepseek-coder-v2",
  ] as const;
  public readonly defaultBaseUrl = DEFAULT_BASE_URL;
  public readonly capabilities: AIProviderCapabilities = {
    streaming: true,
    toolCalling: true,
    structuredOutput: true,
    vision: false,
    localExecution: true,
    requiresApiKey: false,
    supportsCustomEndpoint: true,
    supportsModelDiscovery: true,
    notes:
      "Optional local Ollama-compatible inference. Runs on your hardware and still consumes CPU/GPU, RAM/VRAM, and energy.",
  };

  public getStatus(): AIProviderStatus {
    return {
      providerId: this.id,
      availability: "ready",
      credentialConfigured: true,
      summary: "No API key required · Test connection to verify local Ollama server",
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
      const baseUrl = resolveBaseUrl(config.baseUrl, ctx.env);
      const res = await fetchWithTimeout(
        `${baseUrl}/api/tags`,
        { method: "GET", headers: { Accept: "application/json" } },
        {
          providerId: this.id,
          timeoutMs: config.timeoutMs ?? 10_000,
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
          availability: "unavailable",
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
        .map((m) => m.name)
        .filter((name): name is string => typeof name === "string");

      if (
        config.model &&
        discovered.length > 0 &&
        !discovered.some(
          (m) => m === config.model || m.startsWith(`${config.model}:`)
        )
      ) {
        const missingErr = new NovaProviderError({
          category: "model_unavailable",
          providerId: this.id,
          retryable: false,
          message: `Ollama is reachable at ${baseUrl}, but model "${config.model}" is not installed. Run "ollama pull ${config.model}" or pick an installed model.`,
        });
        return {
          ok: false,
          providerId: this.id,
          availability: "ready",
          message: missingErr.message,
          latencyMs: Date.now() - started,
          discoveredModels: discovered,
          error: missingErr.toJSON(),
          checkedAt,
        };
      }

      return {
        ok: true,
        providerId: this.id,
        availability: "ready",
        message:
          discovered.length > 0
            ? `Connected to Ollama at ${baseUrl} (${discovered.length} local model${discovered.length === 1 ? "" : "s"} available).`
            : `Connected to Ollama at ${baseUrl}, but no local models are installed yet.`,
        latencyMs: Date.now() - started,
        discoveredModels: discovered,
        checkedAt,
      };
    } catch (err) {
      const normalized = normalizeThrownError(this.id, err, ctx.env);
      return {
        ok: false,
        providerId: this.id,
        availability: "unavailable",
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
      const baseUrl = resolveBaseUrl(request.baseUrl, ctx.env);
      const res = await fetchWithTimeout(
        `${baseUrl}/api/chat`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model: request.model,
            messages: request.messages,
            stream: false,
            options:
              request.temperature !== undefined
                ? { temperature: request.temperature }
                : undefined,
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
        message?: { content?: string };
        done_reason?: string;
        prompt_eval_count?: number;
        eval_count?: number;
      };

      return {
        providerId: this.id,
        model: json.model ?? request.model,
        content: json.message?.content ?? "",
        finishReason: json.done_reason,
        usage:
          json.prompt_eval_count !== undefined || json.eval_count !== undefined
            ? {
                inputTokens: json.prompt_eval_count,
                outputTokens: json.eval_count,
                totalTokens:
                  (json.prompt_eval_count ?? 0) + (json.eval_count ?? 0),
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
      const baseUrl = resolveBaseUrl(request.baseUrl, ctx.env);
      const res = await fetchWithTimeout(
        `${baseUrl}/api/chat`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model: request.model,
            messages: request.messages,
            stream: true,
            options:
              request.temperature !== undefined
                ? { temperature: request.temperature }
                : undefined,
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
          message: "Ollama returned an empty stream body.",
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

      for await (const line of readNdjsonLines(res.body, signal)) {
        let parsed: {
          message?: { content?: string };
          done?: boolean;
          done_reason?: string;
          error?: string;
        };
        try {
          parsed = JSON.parse(line) as typeof parsed;
        } catch {
          throw new NovaProviderError({
            category: "streaming_error",
            providerId: this.id,
            retryable: false,
            message: "Received malformed NDJSON chunk from Ollama.",
          });
        }
        if (parsed.error) {
          throw new NovaProviderError({
            category: "streaming_error",
            providerId: this.id,
            retryable: false,
            message: parsed.error,
          });
        }
        const delta = parsed.message?.content;
        if (delta) {
          fullContent += delta;
          onEvent({ type: "delta", providerId: this.id, content: delta });
        }
        if (parsed.done) {
          finishReason = parsed.done_reason ?? "stop";
          break;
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
