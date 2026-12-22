import type { Project } from "../projects/models.js";
import type { RuntimeFileInput } from "../runtime/contracts.js";

export type DeploymentConnectorKind =
  | "vercel"
  | "render"
  | "netlify"
  | "cloudflare"
  | "docker-compose"
  | "self-hosted-export"
  | "custom";

export type DeploymentAvailability =
  | "ready"
  | "contract-only"
  | "unconfigured"
  | "unavailable";

export type DeploymentExecutionState =
  | "prepared-only"
  | "queued"
  | "building"
  | "deploying"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "status-unavailable";

export type DeploymentEnvironment = "development" | "staging" | "production";

export type DeploymentEnvironmentInput = DeploymentEnvironment | "preview";

export interface DeploymentCapabilities {
  staticSites: boolean;
  serverFunctions: boolean;
  customDomains: boolean;
  previewDeployments: boolean;
  portableExport: boolean;
  requiresExternalAccount: boolean;
  supportsDirectApiDeploy?: boolean;
  supportsCancellation?: boolean;
  supportsRollback?: boolean;
  supportsPromotion?: boolean;
  supportsConfigGeneration?: boolean;
  notes: string;
}

export interface EnvironmentSecretRef {
  /** Env var name expected by the app (e.g., DATABASE_URL) */
  key: string;
  /** Server-side gateway env var / secret reference name (NEVER the secret value) */
  refName: string;
  required: boolean;
  /** Computed truthfully by gateway without ever exposing the value */
  configuredOnGateway?: boolean;
}

export interface EnvironmentConfig {
  environment: DeploymentEnvironment;
  targetName: string;
  providerId?: string;
  region?: string;
  customDomain?: string;
  healthCheckPath?: string;
  publicEnv: Record<string, string>;
  secretRefs: EnvironmentSecretRef[];
  updatedAt: string;
}

export interface DeploymentManifest {
  version: string;
  versionNumber: number;
  projectId: string;
  environment: DeploymentEnvironment;
  providerId: string;
  filesHash: string;
  fileCount: number;
  publicEnvKeys: string[];
  secretRefNames: string[];
  createdAt: string;
  promotedFromDeploymentId?: string;
  rolledBackFromDeploymentId?: string;
}

export interface DeploymentHealthCheckResult {
  deploymentId: string;
  url: string | null;
  checkedAt: string;
  status: "healthy" | "unhealthy" | "unreachable" | "not-applicable";
  httpStatus: number | null;
  latencyMs: number | null;
  message: string;
}

export interface DeploymentTargetConfig {
  connectorId: string;
  targetName: string;
  region?: string;
  customDomain?: string;
  environment?: DeploymentEnvironmentInput;
  databaseEngine?: "sqlite" | "postgresql";
  publicEnv?: Record<string, string>;
  secretRefs?: EnvironmentSecretRef[];
  healthCheckPath?: string;
}

export interface DeploymentStatus {
  connectorId: string;
  availability: DeploymentAvailability;
  plannedPhase: string;
  summary: string;
  authenticated?: boolean;
  credentialEnvVars?: string[];
}

export interface DeploymentValidationResult {
  valid: boolean;
  connectorId: string;
  issues: string[];
  warnings?: string[];
}

export interface DeploymentPlanResult {
  connectorId: string;
  projectId: string;
  availability: DeploymentAvailability;
  steps: string[];
  message: string;
}

export interface GeneratedDeployArtifact {
  path: string;
  content: string;
  description: string;
}

export interface DeploymentLogEntry {
  timestamp: string;
  level: "info" | "warn" | "error";
  message: string;
}

export interface DeploymentRecord {
  deploymentId: string;
  providerId: string;
  providerName: string;
  projectId: string;
  projectName: string;
  targetName: string;
  environment: DeploymentEnvironmentInput;
  state: DeploymentExecutionState;
  executedRemotely: boolean;
  deploymentUrl: string | null;
  providerDeploymentId: string | null;
  createdAt: string;
  updatedAt: string;
  summary: string;
  generatedFiles: GeneratedDeployArtifact[];
  instructions: string[];
  logs: DeploymentLogEntry[];
  errorMessage: string | null;
  version?: string;
  versionNumber?: number;
  manifest?: DeploymentManifest;
  healthCheck?: DeploymentHealthCheckResult | null;
  promotedFromDeploymentId?: string | null;
  rolledBackFromDeploymentId?: string | null;
  recoveryGuidance?: string[];
}

export interface DeploymentProviderSummary {
  id: string;
  name: string;
  kind: DeploymentConnectorKind;
  availability: DeploymentAvailability;
  authenticated: boolean;
  credentialEnvVars: string[];
  capabilities: DeploymentCapabilities;
  summary: string;
}

export interface ExecuteDeploymentRequest {
  providerId: string;
  projectId: string;
  projectName: string;
  files: RuntimeFileInput[];
  config: DeploymentTargetConfig;
  mode: "prepare" | "deploy";
  confirmed?: boolean;
  /** Session-only private backend env vars for deployment injection (never persisted to browser storage) */
  privateEnv?: Record<string, string>;
}

export interface PromoteDeploymentRequest {
  projectId: string;
  sourceDeploymentId: string;
  targetEnvironment: "staging" | "production";
  confirmed?: boolean;
  targetName?: string;
  customDomain?: string;
}

export interface RollbackDeploymentRequest {
  projectId: string;
  targetDeploymentId: string;
  confirmed?: boolean;
  reason?: string;
}

export interface DeploymentConnector {
  readonly id: string;
  readonly name: string;
  readonly kind: DeploymentConnectorKind;
  readonly capabilities: DeploymentCapabilities;
  getStatus(config?: Partial<DeploymentTargetConfig>): DeploymentStatus;
  validateConfig(config: DeploymentTargetConfig): DeploymentValidationResult;
  planDeployment(
    project: Project,
    config: DeploymentTargetConfig
  ): Promise<DeploymentPlanResult>;
}

export interface DeploymentCapabilityReport {
  id: string;
  name: string;
  kind: DeploymentConnectorKind;
  capabilities: DeploymentCapabilities;
  status: DeploymentStatus;
}

export function normalizeDeploymentEnvironment(
  env?: DeploymentEnvironmentInput
): DeploymentEnvironment {
  if (env === "development" || env === "staging" || env === "production") {
    return env;
  }
  if (env === "preview") return "staging";
  return "production";
}
