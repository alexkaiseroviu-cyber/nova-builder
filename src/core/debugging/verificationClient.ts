import type {
  DetectedVerificationCheck,
  VerificationActiveStatus,
  VerificationRunRequest,
  VerificationRunSummary,
} from "./contracts.js";

export class VerificationClient {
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
    let parsed: unknown = {};
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error(`Gateway returned non-JSON response (HTTP ${res.status}).`);
      }
    }
    if (!res.ok) {
      const errMsg =
        typeof (parsed as { error?: unknown })?.error === "string"
          ? (parsed as { error: string }).error
          : typeof (parsed as { error?: { message?: string } })?.error?.message === "string"
            ? (parsed as { error: { message: string } }).error.message
            : `Verification request failed (HTTP ${res.status}).`;
      throw new Error(errMsg);
    }
    return parsed as T;
  }

  async detectChecks(
    projectId: string,
    files: { path: string; content: string }[],
    signal?: AbortSignal
  ): Promise<{ checks: DetectedVerificationCheck[] }> {
    return this.requestJson("/api/verification/detect", {
      method: "POST",
      body: JSON.stringify({ projectId, files }),
      signal,
    });
  }

  async runVerification(
    request: VerificationRunRequest,
    signal?: AbortSignal
  ): Promise<VerificationRunSummary> {
    return this.requestJson("/api/verification/run", {
      method: "POST",
      body: JSON.stringify(request),
      signal,
    });
  }

  async cancelVerification(
    projectId: string,
    runId?: string
  ): Promise<{ canceled: boolean }> {
    return this.requestJson("/api/verification/cancel", {
      method: "POST",
      body: JSON.stringify({ projectId, runId }),
    });
  }

  async getStatus(projectId: string): Promise<VerificationActiveStatus> {
    const qs = new URLSearchParams({ projectId }).toString();
    return this.requestJson(`/api/verification/status?${qs}`, {
      method: "GET",
    });
  }

  async getHistory(projectId: string): Promise<{ runs: VerificationRunSummary[] }> {
    const qs = new URLSearchParams({ projectId }).toString();
    return this.requestJson(`/api/verification/history?${qs}`, {
      method: "GET",
    });
  }
}
