import type {
  ApiTestRequest,
  ApiTestResponse,
  DatabaseInspectionPayload,
  DatabaseSamplePayload,
  DependencyInstallPlan,
  DependencyInstallResult,
  MigrationPreview,
  MigrationRecord,
} from "./contracts";
import type {
  RuntimeBrowserDiagnosticInput,
  RuntimeConfig,
  RuntimeFileInput,
  RuntimeStatusPayload,
  RuntimeStatusSnapshot,
  RuntimeStreamEvent,
} from "./contracts.js";

export interface RuntimeEventCallbacks {
  onEvent: (event: RuntimeStreamEvent) => void;
  onError?: (error: Error) => void;
}

export class RuntimeClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(baseUrl?: string, fetchImpl?: typeof fetch) {
    const envUrl =
      typeof import.meta !== "undefined"
        ? (import.meta as { env?: Record<string, string | undefined> }).env
            ?.VITE_AI_GATEWAY_URL
        : undefined;
    this.baseUrl = (baseUrl ?? envUrl ?? "").replace(/\/+$/, "");
    this.fetchImpl = fetchImpl ?? ((...args) => globalThis.fetch(...args));
  }

  private url(path: string): string {
    return `${this.baseUrl}${path}`;
  }

  private async requestJson<T>(
    path: string,
    init?: RequestInit
  ): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchImpl(this.url(path), {
        ...init,
        headers: {
          "Content-Type": "application/json",
          ...(init?.headers ?? {}),
        },
      });
    } catch (err) {
      throw new Error(
        err instanceof Error
          ? `Local NOVA runtime gateway is unreachable: ${err.message}`
          : "Local NOVA runtime gateway is unreachable."
      );
    }

    const text = await res.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }

    if (!res.ok) {
      const msg =
        (parsed as { error?: { message?: string } } | null)?.error?.message ??
        `Runtime gateway returned HTTP ${res.status}.`;
      throw new Error(msg);
    }

    return parsed as T;
  }

  public async getStatus(projectId: string): Promise<RuntimeStatusPayload> {
    return this.requestJson<RuntimeStatusPayload>(
      `/api/runtime/status?projectId=${encodeURIComponent(projectId)}`,
      { method: "GET" }
    );
  }

  public async start(
    projectId: string,
    files: RuntimeFileInput[],
    config?: RuntimeConfig,
    signal?: AbortSignal
  ): Promise<RuntimeStatusPayload> {
    return this.requestJson<RuntimeStatusPayload>("/api/runtime/start", {
      method: "POST",
      body: JSON.stringify({ projectId, files, config }),
      signal,
    });
  }

  public async stop(projectId: string): Promise<RuntimeStatusPayload> {
    return this.requestJson<RuntimeStatusPayload>("/api/runtime/stop", {
      method: "POST",
      body: JSON.stringify({ projectId }),
    });
  }

  public async restart(
    projectId: string,
    files: RuntimeFileInput[],
    config?: RuntimeConfig,
    signal?: AbortSignal
  ): Promise<RuntimeStatusPayload> {
    return this.requestJson<RuntimeStatusPayload>("/api/runtime/restart", {
      method: "POST",
      body: JSON.stringify({ projectId, files, config }),
      signal,
    });
  }

  public async syncFiles(
    projectId: string,
    files: RuntimeFileInput[],
    deletedPaths: string[] = []
  ): Promise<{ synced: boolean; reloaded: boolean; status: RuntimeStatusSnapshot }> {
    return this.requestJson<{
      synced: boolean;
      reloaded: boolean;
      status: RuntimeStatusSnapshot;
    }>("/api/runtime/sync", {
      method: "POST",
      body: JSON.stringify({ projectId, files, deletedPaths }),
    });
  }

  public async reportBrowserDiagnostic(
    input: RuntimeBrowserDiagnosticInput
  ): Promise<void> {
    await this.requestJson("/api/runtime/diagnostics/report", {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  public async clearDiagnostics(projectId: string): Promise<RuntimeStatusPayload> {
    return this.requestJson<RuntimeStatusPayload>(
      "/api/runtime/diagnostics/clear",
      {
        method: "POST",
        body: JSON.stringify({ projectId }),
      }
    );
  }

  public async restartService(
    projectId: string,
    service: "frontend" | "backend",
    files: RuntimeFileInput[],
    config?: RuntimeConfig,
    signal?: AbortSignal
  ): Promise<RuntimeStatusPayload> {
    return this.requestJson<RuntimeStatusPayload>(
      "/api/runtime/restart-service",
      {
        method: "POST",
        body: JSON.stringify({ projectId, service, files, config }),
        signal,
      }
    );
  }

  public async inspectDatabase(
    projectId: string,
    files: RuntimeFileInput[]
  ): Promise<DatabaseInspectionPayload> {
    return this.requestJson<DatabaseInspectionPayload>(
      "/api/runtime/database/inspect",
      {
        method: "POST",
        body: JSON.stringify({ projectId, files }),
      }
    );
  }

  public async previewMigrations(
    projectId: string,
    files: RuntimeFileInput[]
  ): Promise<MigrationPreview> {
    return this.requestJson<MigrationPreview>(
      "/api/runtime/database/migrations/preview",
      {
        method: "POST",
        body: JSON.stringify({ projectId, files }),
      }
    );
  }

  public async applyMigrations(
    projectId: string,
    files: RuntimeFileInput[],
    confirmDestructive = false
  ): Promise<{ applied: MigrationRecord[]; inspection: DatabaseInspectionPayload }> {
    return this.requestJson<{
      applied: MigrationRecord[];
      inspection: DatabaseInspectionPayload;
    }>("/api/runtime/database/migrations/apply", {
      method: "POST",
      body: JSON.stringify({ projectId, files, confirmDestructive }),
    });
  }

  public async getTableSample(
    projectId: string,
    files: RuntimeFileInput[],
    tableName: string,
    limit = 25
  ): Promise<DatabaseSamplePayload> {
    return this.requestJson<DatabaseSamplePayload>(
      "/api/runtime/database/sample",
      {
        method: "POST",
        body: JSON.stringify({ projectId, files, tableName, limit }),
      }
    );
  }

  public async planDependencies(
    projectId: string,
    files: RuntimeFileInput[]
  ): Promise<DependencyInstallPlan> {
    return this.requestJson<DependencyInstallPlan>(
      "/api/runtime/dependencies/plan",
      {
        method: "POST",
        body: JSON.stringify({ projectId, files }),
      }
    );
  }

  public async installDependencies(
    projectId: string,
    files: RuntimeFileInput[],
    options: {
      approved: boolean;
      packages?: Array<{ name: string; version: string }>;
      signal?: AbortSignal;
    }
  ): Promise<DependencyInstallResult> {
    return this.requestJson<DependencyInstallResult>(
      "/api/runtime/dependencies/install",
      {
        method: "POST",
        body: JSON.stringify({
          projectId,
          files,
          approved: options.approved,
          packages: options.packages,
        }),
        signal: options.signal,
      }
    );
  }

  public async testApiEndpoint(
    input: ApiTestRequest
  ): Promise<ApiTestResponse> {
    return this.requestJson<ApiTestResponse>("/api/runtime/api-test", {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  public async cleanupProject(projectId: string): Promise<void> {
    try {
      await this.requestJson(
        `/api/runtime/project?projectId=${encodeURIComponent(projectId)}`,
        { method: "DELETE" }
      );
    } catch {
      // Best-effort cleanup when gateway is offline
    }
  }

  public async subscribeEvents(
    projectId: string,
    callbacks: RuntimeEventCallbacks,
    signal?: AbortSignal
  ): Promise<void> {
    let res: Response;
    try {
      res = await this.fetchImpl(
        this.url(`/api/runtime/events?projectId=${encodeURIComponent(projectId)}`),
        {
          method: "GET",
          headers: { Accept: "text/event-stream" },
          signal,
        }
      );
    } catch (err) {
      if (signal?.aborted) return;
      callbacks.onError?.(
        err instanceof Error ? err : new Error("Failed to connect to runtime events.")
      );
      return;
    }

    if (!res.ok || !res.body) {
      if (!signal?.aborted) {
        callbacks.onError?.(
          new Error(`Runtime event stream failed with HTTP ${res.status}.`)
        );
      }
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let boundary = buffer.indexOf("\n\n");
        while (boundary !== -1) {
          const rawBlock = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);

          const dataLines = rawBlock
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trim());

          if (dataLines.length > 0) {
            try {
              const event = JSON.parse(dataLines.join("\n")) as RuntimeStreamEvent;
              callbacks.onEvent(event);
            } catch {
              // Ignore malformed event blocks
            }
          }

          boundary = buffer.indexOf("\n\n");
        }
      }
    } catch (err) {
      if (!signal?.aborted) {
        callbacks.onError?.(
          err instanceof Error ? err : new Error("Runtime event stream closed.")
        );
      }
    } finally {
      try {
        await reader.cancel();
      } catch {
        // Ignore cancel errors
      }
    }
  }
}
