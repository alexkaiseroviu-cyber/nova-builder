import {
  type AICompletionRequest,
  type AICompletionResponse,
  type AIConnectionTestResult,
  type AIProviderCapabilities,
  type AIProviderConfig,
  type AIProviderStatus,
  type GenericHttpProviderConfig,
  NovaProviderError,
  type NovaStreamEvent,
} from "../../src/core/ai/contracts.js";
import { ALLOWED_CREDENTIAL_ENV_VARS, readConfiguredCredential } from "../env.js";
import { normalizeHttpError, normalizeThrownError } from "../errors.js";
import { fetchWithTimeout } from "../fetchWithTimeout.js";
import type { AIProviderServerAdapter, GatewayRuntimeContext } from "../registry.js";
import { assertSafeExternalUrl } from "../ssrfGuard.js";
import { readNdjsonLines, readSseFrames } from "./streamParser.js";

const FORBIDDEN_CUSTOM_HEADERS = new Set([
  "host",
  "authorization",
  "cookie",
  "x-api-key",
  "x-goog-api-key",
]);

function extractByPath(source: unknown, path: string): string {
  const segments = path.trim().split(".").filter(Boolean);
  let current: unknown = source;
  for (const segment of segments) {
    if (current === null || current === undefined) return "";
    if (Array.isArray(current)) {
      const idx = Number(segment);
      if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) return "";
      current = current[idx];
    } else if (typeof current === "object") {
      current = (current as Record<string, unknown>)[segment];
    } else {
      return "";
    }
  }
  if (typeof current === "string") return current;
  if (current === null || current === undefined) return "";
  return JSON.stringify(current);
}

function buildHeaders(
  cfg: GenericHttpProviderConfig,
  env: Record<string, string | undefined>
): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };

  for (const [key, value] of Object.entries(cfg.headers ?? {})) {
    const lower = key.trim().toLowerCase();
    if (!lower || FORBIDDEN_CUSTOM_HEADERS.has(lower)) {
      throw new NovaProviderError({
        category: "configuration_error",
        providerId: "generic-http",
        retryable: false,
        message: `Custom header "${key}" is not allowed. Configure credentials via server-side environment variables.`,
      });
    }
    headers[key.trim()] = value;
  }

  if (cfg.authMode !== "none") {
    const envVar = cfg.credentialEnvVar?.trim() || "GENERIC_AI_API_KEY";
    if (!ALLOWED_CREDENTIAL_ENV_VARS.has(envVar)) {
      throw new NovaProviderError({
        category: "configuration_error",
        providerId: "generic-http",
        retryable: false,
        message: `Credential env var "${envVar}" is not in the gateway allowlist.`,
      });
    }
    const secret = readConfiguredCredential(envVar, env);
    if (!secret) {
      throw new NovaProviderError({
        category: "missing_credential",
        providerId: "generic-http",
        retryable: false,
        message: `${envVar} is not configured in the local gateway environment.`,
      });
    }
    if (cfg.authMode === "bearer_env") {
      headers.Authorization = `Bearer ${secret}`;
    } else if (cfg.authMode === "header_env") {
      const headerName = cfg.authHeaderName?.trim() || "X-API-Key";
      headers[headerName] = secret;
    }
  }

  return headers;
}

function buildRequestBody(
  request: AICompletionRequest,
  cfg: GenericHttpProviderConfig,
  stream: boolean
): string {
  const lastUserPrompt =
    [...request.messages].reverse().find((m) => m.role === "user")?.content ??
    request.messages[request.messages.length - 1]?.content ??
    "";

  if (cfg.requestFormat === "openai_chat") {
    return JSON.stringify({
      model: request.model,
      messages: request.messages,
      temperature: request.temperature,
      max_tokens: request.maxTokens,
      stream,
    });
  }

  if (cfg.requestFormat === "json_prompt") {
    return JSON.stringify({
      model: request.model,
      prompt: lastUserPrompt,
      messages: request.messages,
      stream,
    });
  }

  // custom_template
  const template = cfg.customBodyTemplate?.trim();
  if (!template) {
    throw new NovaProviderError({
      category: "configuration_error",
      providerId: "generic-http",
      retryable: false,
      message: "Custom body template is required when requestFormat is custom_template.",
    });
  }
  const rendered = template
    .replaceAll("{{model}}", JSON.stringify(request.model).slice(1, -1))
    .replaceAll("{{prompt}}", JSON.stringify(lastUserPrompt).slice(1, -1));
  try {
    JSON.parse(rendered);
  } catch {
    throw new NovaProviderError({
      category: "configuration_error",
      providerId: "generic-http",
      retryable: false,
      message: "Rendered custom body template is not valid JSON.",
    });
  }
  return rendered;
}

function resolveGenericConfig(
  cfg: GenericHttpProviderConfig | undefined,
  fallbackBaseUrl?: string
): GenericHttpProviderConfig {
  const baseUrl = cfg?.baseUrl?.trim() || fallbackBaseUrl?.trim() || "";
  if (!baseUrl) {
    throw new NovaProviderError({
      category: "configuration_error",
      providerId: "generic-http",
      retryable: false,
      message:
        "Generic HTTP provider requires an HTTPS endpoint URL in Settings.",
    });
  }
  return {
    baseUrl,
    method: cfg?.method === "PUT" ? "PUT" : "POST",
    headers: cfg?.headers ?? {},
    authMode: cfg?.authMode ?? "none",
    authHeaderName: cfg?.authHeaderName,
    credentialEnvVar: cfg?.credentialEnvVar ?? "GENERIC_AI_API_KEY",
    requestFormat: cfg?.requestFormat ?? "openai_chat",
    customBodyTemplate: cfg?.customBodyTemplate,
    responsePath: cfg?.responsePath?.trim() || "choices.0.message.content",
    streamFormat: cfg?.streamFormat ?? "none",
  };
}

export class GenericHttpAdapter implements AIProviderServerAdapter {
  public readonly id = "generic-http";
  public readonly name = "Generic HTTP Provider";
  public readonly kind = "generic-http" as const;
  public readonly defaultModels = ["custom-model"] as const;
  public readonly defaultBaseUrl = "";
  public readonly credentialEnvVar = "GENERIC_AI_API_KEY";
  public readonly capabilities: AIProviderCapabilities = {
    streaming: true,
    toolCalling: false,
    structuredOutput: false,
    vision: false,
    localExecution: false,
    requiresApiKey: false,
    supportsCustomEndpoint: true,
    supportsModelDiscovery: false,
    notes:
      "Configurable external HTTPS endpoint with strict SSRF protection, private-IP/loopback blocking, and env-based auth.",
  };

  public getStatus(ctx: GatewayRuntimeContext): AIProviderStatus {
    const keySet = Boolean(
      readConfiguredCredential("GENERIC_AI_API_KEY", ctx.env)
    );
    return {
      providerId: this.id,
      availability: "ready",
      credentialConfigured: keySet,
      credentialEnvVar: this.credentialEnvVar,
      summary: keySet
        ? "Ready · GENERIC_AI_API_KEY set · Configure HTTPS endpoint in Settings"
        : "Ready · Configure HTTPS endpoint in Settings (optional env auth)",
    };
  }

  private async validateUrl(
    rawUrl: string,
    ctx: GatewayRuntimeContext
  ): Promise<URL> {
    return assertSafeExternalUrl(rawUrl, this.id, {
      allowHttp: ctx.env.NOVA_GENERIC_ALLOW_HTTP === "true",
      gatewayHost: ctx.gatewayHost,
      gatewayPort: ctx.gatewayPort,
      dnsLookup: ctx.dnsLookup,
    });
  }

  public async testConnection(
    config: AIProviderConfig,
    ctx: GatewayRuntimeContext,
    signal?: AbortSignal
  ): Promise<AIConnectionTestResult> {
    const started = Date.now();
    const checkedAt = new Date().toISOString();
    try {
      const cfg = resolveGenericConfig(config.genericHttp, config.baseUrl);
      await this.validateUrl(cfg.baseUrl, ctx);
      const headers = buildHeaders(cfg, ctx.env);

      const probeBody = buildRequestBody(
        {
          providerId: this.id,
          model: config.model || "custom-model",
          messages: [{ role: "user", content: "ping" }],
          maxTokens: 8,
        },
        cfg,
        false
      );

      const res = await fetchWithTimeout(
        cfg.baseUrl,
        {
          method: cfg.method,
          headers,
          body: probeBody,
        },
        {
          providerId: this.id,
          timeoutMs: config.timeoutMs ?? 15_000,
          signal,
          fetchImpl: ctx.fetchImpl,
          validateRedirectUrl: async (nextUrl) => {
            await this.validateUrl(nextUrl, ctx);
          },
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

      return {
        ok: true,
        providerId: this.id,
        availability: "ready",
        message: `Generic HTTP endpoint responded with HTTP ${res.status}.`,
        latencyMs: Date.now() - started,
        checkedAt,
      };
    } catch (err) {
      const normalized = normalizeThrownError(this.id, err, ctx.env);
      return {
        ok: false,
        providerId: this.id,
        availability:
          normalized.category === "configuration_error" ||
          normalized.category === "missing_credential"
            ? "unconfigured"
            : "unavailable",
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
      const cfg = resolveGenericConfig(request.genericHttp, request.baseUrl);
      await this.validateUrl(cfg.baseUrl, ctx);
      const headers = buildHeaders(cfg, ctx.env);
      const body = buildRequestBody(request, cfg, false);

      const res = await fetchWithTimeout(
        cfg.baseUrl,
        {
          method: cfg.method,
          headers,
          body,
        },
        {
          providerId: this.id,
          timeoutMs: request.timeoutMs,
          signal,
          fetchImpl: ctx.fetchImpl,
          validateRedirectUrl: async (nextUrl) => {
            await this.validateUrl(nextUrl, ctx);
          },
        }
      );

      if (!res.ok) {
        const errBody = await res.text();
        throw normalizeHttpError(this.id, res.status, errBody, ctx.env);
      }

      const json = (await res.json()) as unknown;
      const content = extractByPath(json, cfg.responsePath);

      return {
        providerId: this.id,
        model: request.model,
        content,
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
      const cfg = resolveGenericConfig(request.genericHttp, request.baseUrl);
      if (cfg.streamFormat === "none") {
        // Non-streaming fallback wrapped into normalized NOVA events
        onEvent({
          type: "start",
          providerId: this.id,
          model: request.model,
          startedAt: new Date().toISOString(),
        });
        const result = await this.generate(request, ctx, signal);
        if (result.content) {
          onEvent({
            type: "delta",
            providerId: this.id,
            content: result.content,
          });
        }
        onEvent({
          type: "done",
          providerId: this.id,
          model: result.model,
          content: result.content,
          latencyMs: Date.now() - started,
        });
        return;
      }

      await this.validateUrl(cfg.baseUrl, ctx);
      const headers = buildHeaders(cfg, ctx.env);
      const body = buildRequestBody(request, cfg, true);

      const res = await fetchWithTimeout(
        cfg.baseUrl,
        {
          method: cfg.method,
          headers: {
            ...headers,
            Accept:
              cfg.streamFormat === "sse_openai"
                ? "text/event-stream"
                : "application/x-ndjson",
          },
          body,
        },
        {
          providerId: this.id,
          timeoutMs: request.timeoutMs,
          signal,
          fetchImpl: ctx.fetchImpl,
          validateRedirectUrl: async (nextUrl) => {
            await this.validateUrl(nextUrl, ctx);
          },
        }
      );

      if (!res.ok) {
        const errBody = await res.text();
        throw normalizeHttpError(this.id, res.status, errBody, ctx.env);
      }
      if (!res.body) {
        throw new NovaProviderError({
          category: "streaming_error",
          providerId: this.id,
          retryable: true,
          message: "Generic HTTP provider returned an empty stream body.",
        });
      }

      onEvent({
        type: "start",
        providerId: this.id,
        model: request.model,
        startedAt: new Date().toISOString(),
      });

      let fullContent = "";

      if (cfg.streamFormat === "sse_openai") {
        for await (const frame of readSseFrames(res.body, signal)) {
          if (frame.data === "[DONE]") break;
          const parsed = JSON.parse(frame.data) as {
            choices?: Array<{ delta?: { content?: string } }>;
          };
          const delta = parsed.choices?.[0]?.delta?.content ?? "";
          if (delta) {
            fullContent += delta;
            onEvent({ type: "delta", providerId: this.id, content: delta });
          }
        }
      } else {
        for await (const line of readNdjsonLines(res.body, signal)) {
          const parsed = JSON.parse(line) as unknown;
          const delta = extractByPath(parsed, cfg.responsePath);
          if (delta) {
            fullContent += delta;
            onEvent({ type: "delta", providerId: this.id, content: delta });
          }
        }
      }

      if (!signal?.aborted) {
        onEvent({
          type: "done",
          providerId: this.id,
          model: request.model,
          content: fullContent,
          latencyMs: Date.now() - started,
        });
      }
    } catch (err) {
      const normalized = normalizeThrownError(this.id, err, ctx.env);
      onEvent({ type: "error", providerId: this.id, error: normalized.toJSON() });
    }
  }
}
