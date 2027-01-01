import {
  type AICompletionRequest,
  type AICompletionResponse,
  type AIConnectionTestResult,
  type AIProviderCapabilityReport,
  type AIProviderConfig,
  NovaProviderError,
  type NovaProviderErrorPayload,
  type NovaStreamEvent,
} from "./contracts";

export interface GatewayHealth {
  online: boolean;
  version?: string;
  message?: string;
}

export class GatewayAIClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(baseUrl: string = "", fetchImpl: typeof fetch = (...args) => globalThis.fetch(...args)) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.fetchImpl = fetchImpl;
  }

  public async checkHealth(signal?: AbortSignal): Promise<GatewayHealth> {
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/api/health`, {
        method: "GET",
        signal,
      });
      if (!res.ok) {
        return {
          online: false,
          message: `Gateway returned HTTP ${res.status}.`,
        };
      }
      const data = (await res.json()) as { version?: string };
      return { online: true, version: data.version };
    } catch {
      return {
        online: false,
        message: "Local AI gateway is offline. Run npm run dev:gateway.",
      };
    }
  }

  public async listProviders(
    signal?: AbortSignal
  ): Promise<AIProviderCapabilityReport[]> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/ai/providers`, {
      method: "GET",
      signal,
    });
    if (!res.ok) {
      throw await this.parseError(res, "gateway");
    }
    const data = (await res.json()) as {
      providers: AIProviderCapabilityReport[];
    };
    return data.providers;
  }

  public async testConnection(
    config: AIProviderConfig,
    signal?: AbortSignal
  ): Promise<AIConnectionTestResult> {
    try {
      const res = await this.fetchImpl(
        `${this.baseUrl}/api/ai/providers/${encodeURIComponent(config.providerId)}/test`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(config),
          signal,
        }
      );
      if (!res.ok) {
        const err = await this.parseError(res, config.providerId);
        return {
          ok: false,
          providerId: config.providerId,
          availability: "unavailable",
          message: err.message,
          error: err.toJSON(),
          checkedAt: new Date().toISOString(),
        };
      }
      return (await res.json()) as AIConnectionTestResult;
    } catch (err) {
      if (err instanceof NovaProviderError) {
        return {
          ok: false,
          providerId: config.providerId,
          availability: "unavailable",
          message: err.message,
          error: err.toJSON(),
          checkedAt: new Date().toISOString(),
        };
      }
      return {
        ok: false,
        providerId: config.providerId,
        availability: "gateway-offline",
        message:
          "Could not reach the local AI gateway. Start it with npm run dev:gateway.",
        checkedAt: new Date().toISOString(),
      };
    }
  }

  public async generate(
    request: AICompletionRequest,
    signal?: AbortSignal
  ): Promise<AICompletionResponse> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/ai/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
      signal,
    });
    if (!res.ok) {
      throw await this.parseError(res, request.providerId);
    }
    return (await res.json()) as AICompletionResponse;
  }

  public async stream(
    request: AICompletionRequest,
    onEvent: (event: NovaStreamEvent) => void,
    signal?: AbortSignal
  ): Promise<void> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/api/ai/stream`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify(request),
        signal,
      });
    } catch (err) {
      if (signal?.aborted) {
        return;
      }
      onEvent({
        type: "error",
        providerId: request.providerId,
        error: {
          category: "provider_unavailable",
          providerId: request.providerId,
          retryable: true,
          message:
            err instanceof Error
              ? err.message
              : "Could not reach the local AI gateway.",
        },
      });
      return;
    }

    if (!res.ok) {
      const err = await this.parseError(res, request.providerId);
      onEvent({
        type: "error",
        providerId: request.providerId,
        error: err.toJSON(),
      });
      return;
    }

    if (!res.body) {
      onEvent({
        type: "error",
        providerId: request.providerId,
        error: {
          category: "streaming_error",
          providerId: request.providerId,
          retryable: true,
          message: "Gateway returned an empty SSE stream.",
        },
      });
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";

    try {
      while (true) {
        if (signal?.aborted) break;
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() ?? "";

        for (const frame of frames) {
          const dataLines = frame
            .split(/\r?\n/)
            .filter((l) => l.startsWith("data:"))
            .map((l) => l.slice(5).trimStart());
          if (dataLines.length === 0) continue;
          const parsed = JSON.parse(dataLines.join("\n")) as NovaStreamEvent;
          onEvent(parsed);
        }
      }
    } finally {
      try {
        await reader.cancel();
      } catch {
        // Ignore reader cancel errors
      }
    }
  }

  private async parseError(
    res: Response,
    providerId: string
  ): Promise<NovaProviderError> {
    try {
      const body = (await res.json()) as { error?: NovaProviderErrorPayload };
      if (body.error) {
        return new NovaProviderError(body.error);
      }
    } catch {
      // Fallback below
    }
    return new NovaProviderError({
      category: "unknown_provider_error",
      providerId,
      statusCode: res.status,
      retryable: res.status >= 500,
      message: `Gateway request failed with HTTP ${res.status}.`,
    });
  }
}
