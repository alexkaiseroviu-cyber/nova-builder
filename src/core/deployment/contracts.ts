import type { Project } from "../projects/models";

export type DeploymentConnectorKind =
  | "vercel"
  | "netlify"
  | "cloudflare"
  | "self-hosted-export"
  | "custom";

export type DeploymentAvailability =
  | "ready"
  | "contract-only"
  | "unconfigured"
  | "unavailable";

export interface DeploymentCapabilities {
  staticSites: boolean;
  serverFunctions: boolean;
  customDomains: boolean;
  previewDeployments: boolean;
  portableExport: boolean;
  requiresExternalAccount: boolean;
  notes: string;
}

export interface DeploymentTargetConfig {
  connectorId: string;
  targetName: string;
  region?: string;
  customDomain?: string;
  environment?: "preview" | "production";
}

export interface DeploymentStatus {
  connectorId: string;
  availability: DeploymentAvailability;
  plannedPhase: string;
  summary: string;
}

export interface DeploymentValidationResult {
  valid: boolean;
  connectorId: string;
  issues: string[];
}

export interface DeploymentPlanResult {
  connectorId: string;
  projectId: string;
  availability: DeploymentAvailability;
  steps: string[];
  message: string;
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
