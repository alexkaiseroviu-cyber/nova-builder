import type {
  DeploymentHealthCheckResult,
  DeploymentProviderSummary,
  DeploymentRecord,
  DeploymentValidationResult,
  EnvironmentConfig,
  ExecuteDeploymentRequest,
  PromoteDeploymentRequest,
  RollbackDeploymentRequest,
} from "./contracts.js";

export interface PostgresInspectRequest {
  projectId: string;
  files: { path: string; content: string }[];
  connectionString?: string;
}

export interface PostgresMigrationApplyRequest extends PostgresInspectRequest {
  confirmDestructive?: boolean;
}

export class DeploymentGatewayClient {
  private readonly baseUrl: string;

  constructor(baseUrl = "") {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  private async requestJson<T>(path: string, init?: RequestInit): Promise<T> {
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

  public listProviders(): Promise<{ providers: DeploymentProviderSummary[] }> {
    return this.requestJson<{ providers: DeploymentProviderSummary[] }>(
      "/api/deploy/providers"
    );
  }

  public validateConfig(payload: {
    providerId: string;
    config: ExecuteDeploymentRequest["config"];
  }): Promise<DeploymentValidationResult> {
    return this.requestJson<DeploymentValidationResult>("/api/deploy/validate", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  public executeDeployment(
    payload: ExecuteDeploymentRequest
  ): Promise<DeploymentRecord> {
    return this.requestJson<DeploymentRecord>("/api/deploy/execute", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  public cancelDeployment(deploymentId: string): Promise<DeploymentRecord> {
    return this.requestJson<DeploymentRecord>("/api/deploy/cancel", {
      method: "POST",
      body: JSON.stringify({ deploymentId }),
    });
  }

  public getDeploymentHistory(
    projectId: string
  ): Promise<{ projectId: string; deployments: DeploymentRecord[] }> {
    return this.requestJson<{ projectId: string; deployments: DeploymentRecord[] }>(
      `/api/deploy/history?projectId=${encodeURIComponent(projectId)}`
    );
  }

  public refreshDeploymentStatus(deploymentId: string): Promise<DeploymentRecord> {
    return this.requestJson<DeploymentRecord>(
      `/api/deploy/status?deploymentId=${encodeURIComponent(deploymentId)}`
    );
  }

  public getEnvironments(
    projectId: string
  ): Promise<{ environments: EnvironmentConfig[] }> {
    return this.requestJson<{ environments: EnvironmentConfig[] }>(
      `/api/deploy/environments?projectId=${encodeURIComponent(projectId)}`
    );
  }

  public saveEnvironment(
    projectId: string,
    environment: Omit<EnvironmentConfig, "updatedAt">
  ): Promise<EnvironmentConfig> {
    return this.requestJson<EnvironmentConfig>("/api/deploy/environments", {
      method: "POST",
      body: JSON.stringify({ projectId, environment }),
    });
  }

  public checkHealth(
    deploymentId: string,
    healthCheckPath?: string
  ): Promise<DeploymentHealthCheckResult> {
    return this.requestJson<DeploymentHealthCheckResult>("/api/deploy/health", {
      method: "POST",
      body: JSON.stringify({ deploymentId, healthCheckPath }),
    });
  }

  public promoteDeployment(
    request: PromoteDeploymentRequest
  ): Promise<DeploymentRecord> {
    return this.requestJson<DeploymentRecord>("/api/deploy/promote", {
      method: "POST",
      body: JSON.stringify(request),
    });
  }

  public rollbackDeployment(
    request: RollbackDeploymentRequest
  ): Promise<DeploymentRecord> {
    return this.requestJson<DeploymentRecord>("/api/deploy/rollback", {
      method: "POST",
      body: JSON.stringify(request),
    });
  }
}
