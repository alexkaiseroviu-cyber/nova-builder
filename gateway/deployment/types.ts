import type {
  DeploymentCapabilities,
  DeploymentConnectorKind,
  DeploymentLogEntry,
  DeploymentProviderSummary,
  DeploymentRecord,
  DeploymentTargetConfig,
  DeploymentValidationResult,
  ExecuteDeploymentRequest,
  GeneratedDeployArtifact,
} from "../../src/core/deployment/contracts.js";
import type { RuntimeAdapterId } from "../../src/core/runtime/contracts.js";

export interface DeploymentFetchFn {
  (url: string, init?: RequestInit): Promise<Response>;
}

export interface ServerDeploymentContext {
  env: Record<string, string | undefined>;
  fetchImpl: DeploymentFetchFn;
  runtimeKind: RuntimeAdapterId | null;
  extraSecrets: string[];
}

/** Artifacts produced by prepareArtifacts(), forwarded to live remote deploys. */
export interface PreparedDeploymentArtifacts {
  artifacts: GeneratedDeployArtifact[];
  instructions: string[];
  summary: string;
}

export interface ServerDeploymentProvider {
  readonly id: string;
  readonly name: string;
  readonly kind: DeploymentConnectorKind;
  readonly credentialEnvVars: readonly string[];
  readonly capabilities: DeploymentCapabilities;

  getSummary(env: Record<string, string | undefined>): DeploymentProviderSummary;
  validateConfig(
    config: DeploymentTargetConfig,
    env: Record<string, string | undefined>
  ): DeploymentValidationResult;
  prepareArtifacts(
    request: ExecuteDeploymentRequest,
    ctx: ServerDeploymentContext
  ): PreparedDeploymentArtifacts;
  executeRemoteDeploy?(
    request: ExecuteDeploymentRequest,
    ctx: ServerDeploymentContext,
    appendLog: (level: DeploymentLogEntry["level"], message: string) => void,
    prepared?: PreparedDeploymentArtifacts
  ): Promise<{
    state: DeploymentRecord["state"];
    deploymentUrl: string | null;
    providerDeploymentId: string | null;
    summary: string;
    errorMessage: string | null;
  }>;
  pollStatus?(
    record: DeploymentRecord,
    ctx: ServerDeploymentContext
  ): Promise<{
    state: DeploymentRecord["state"];
    deploymentUrl: string | null;
    summary: string;
  }>;
  cancelDeployment?(
    record: DeploymentRecord,
    ctx: ServerDeploymentContext
  ): Promise<{
    cancelled: boolean;
    summary: string;
  }>;
}
