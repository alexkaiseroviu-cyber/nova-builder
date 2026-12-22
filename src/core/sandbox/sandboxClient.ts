import type { RuntimeFileInput } from "../runtime/contracts.js";
import type {
  SandboxBackendKind,
  SandboxCapabilities,
  SandboxCleanupReport,
  SandboxHealthReport,
  SandboxInstanceSnapshot,
  SandboxNetworkPolicy,
  SandboxResourceLimits,
} from "./contracts.js";

export interface SandboxStartClientInput {
  projectId: string;
  files: RuntimeFileInput[];
  backend?: SandboxBackendKind;
  mode?: "frontend" | "backend" | "fullstack";
  enablePostgres?: boolean;
  networkPolicy?: SandboxNetworkPolicy;
  resourceLimits?: Partial<SandboxResourceLimits>;
  image?: string;
}

export class SandboxGatewayClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options?: { baseUrl?: string; fetchImpl?: typeof fetch }) {
    this.baseUrl = (options?.baseUrl ?? "").replace(/\/+$/, "");
    this.fetchImpl = options?.fetchImpl ?? fetch.bind(globalThis);
  }

  private async requestJson<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    if (!res.ok) {
      const msg =
        parsed &&
        typeof parsed === "object" &&
        "error" in parsed &&
        typeof (parsed as { error?: { message?: string } }).error?.message === "string"
          ? (parsed as { error: { message: string } }).error.message
          : `Sandbox request failed (${res.status})`;
      throw new Error(msg);
    }
    return parsed as T;
  }

  public getCapabilities(): Promise<SandboxCapabilities> {
    return this.requestJson<SandboxCapabilities>("/api/sandbox/capabilities", {
      method: "GET",
    });
  }

  public listInstances(): Promise<{ instances: SandboxInstanceSnapshot[] }> {
    return this.requestJson<{ instances: SandboxInstanceSnapshot[] }>(
      "/api/sandbox/list",
      { method: "GET" }
    );
  }

  public getStatus(projectId: string): Promise<SandboxInstanceSnapshot | null> {
    return this.requestJson<{ instance: SandboxInstanceSnapshot | null }>(
      `/api/sandbox/status?projectId=${encodeURIComponent(projectId)}`,
      { method: "GET" }
    ).then((r) => r.instance);
  }

  public start(input: SandboxStartClientInput): Promise<SandboxInstanceSnapshot> {
    return this.requestJson<SandboxInstanceSnapshot>("/api/sandbox/start", {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  public stop(projectId: string): Promise<SandboxInstanceSnapshot | null> {
    return this.requestJson<{ instance: SandboxInstanceSnapshot | null }>(
      "/api/sandbox/stop",
      {
        method: "POST",
        body: JSON.stringify({ projectId }),
      }
    ).then((r) => r.instance);
  }

  public syncFiles(
    projectId: string,
    files: RuntimeFileInput[],
    deletedPaths?: string[]
  ): Promise<{ synced: number; removed: number }> {
    return this.requestJson<{ synced: number; removed: number }>(
      "/api/sandbox/sync",
      {
        method: "POST",
        body: JSON.stringify({ projectId, files, deletedPaths }),
      }
    );
  }

  public healthCheck(projectId: string): Promise<SandboxHealthReport> {
    return this.requestJson<SandboxHealthReport>("/api/sandbox/health", {
      method: "POST",
      body: JSON.stringify({ projectId }),
    });
  }

  public cleanupStale(): Promise<SandboxCleanupReport> {
    return this.requestJson<SandboxCleanupReport>("/api/sandbox/cleanup-stale", {
      method: "POST",
      body: JSON.stringify({}),
    });
  }
}
