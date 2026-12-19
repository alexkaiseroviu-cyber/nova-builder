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
  supportsConfigGeneration?: boolean;
  notes: string;
}

export interface DeploymentTargetConfig {
  connectorId: string;
  targetName: string;
  region?: string;
  customDomain?: string;
  environment?: "preview" | "production";
  databaseEngine?: "sqlite" | "postgresql";
  publicEnv?: Record<string, string>;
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
  environment: "preview" | "production";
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
