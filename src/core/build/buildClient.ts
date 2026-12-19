import type {
  BuildHistoryResponse,
  ProductionBuildRecord,
  StartBuildRequest,
} from "./contracts.js";
import type {
  ExportProjectRequest,
  ExportProjectResponse,
} from "../export/contracts.js";

export class BuildAndExportClient {
  private readonly baseUrl: string;

  constructor(baseUrl = "") {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  private async requestJson<T>(
    path: string,
    init?: RequestInit
  ): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
    const text = await res.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error(`Invalid JSON response from gateway (${res.status}).`);
      }
    }
    if (!res.ok) {
      const msg =
        parsed && typeof parsed === "object" && "error" in parsed
          ? String((parsed as { error: unknown }).error)
          : `Gateway request failed (${res.status}).`;
      throw new Error(msg);
    }
    return parsed as T;
  }

  public startBuild(payload: StartBuildRequest): Promise<ProductionBuildRecord> {
    return this.requestJson<ProductionBuildRecord>("/api/build/start", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  public cancelBuild(projectId: string): Promise<ProductionBuildRecord | null> {
    return this.requestJson<ProductionBuildRecord | null>("/api/build/cancel", {
      method: "POST",
      body: JSON.stringify({ projectId }),
    });
  }

  public getBuildHistory(projectId: string): Promise<BuildHistoryResponse> {
    return this.requestJson<BuildHistoryResponse>(
      `/api/build/history?projectId=${encodeURIComponent(projectId)}`
    );
  }

  public exportProjectZip(
    payload: ExportProjectRequest
  ): Promise<ExportProjectResponse> {
    return this.requestJson<ExportProjectResponse>("/api/export/zip", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }
}
