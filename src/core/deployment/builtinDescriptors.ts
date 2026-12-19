import type { Project } from "../projects/models";
import type {
  DeploymentAvailability,
  DeploymentCapabilities,
  DeploymentConnector,
  DeploymentConnectorKind,
  DeploymentPlanResult,
  DeploymentStatus,
  DeploymentTargetConfig,
  DeploymentValidationResult,
} from "./contracts";
import { DeploymentConnectorRegistry } from "./registry";

interface DeploymentDescriptor {
  id: string;
  name: string;
  kind: DeploymentConnectorKind;
  availability: DeploymentAvailability;
  plannedPhase: string;
  statusSummary: string;
  capabilities: DeploymentCapabilities;
}

class ContractDeploymentConnector implements DeploymentConnector {
  public readonly id: string;
  public readonly name: string;
  public readonly kind: DeploymentConnectorKind;
  public readonly capabilities: DeploymentCapabilities;
  private readonly availability: DeploymentAvailability;
  private readonly plannedPhase: string;
  private readonly statusSummary: string;

  constructor(descriptor: DeploymentDescriptor) {
    this.id = descriptor.id;
    this.name = descriptor.name;
    this.kind = descriptor.kind;
    this.capabilities = descriptor.capabilities;
    this.availability = descriptor.availability;
    this.plannedPhase = descriptor.plannedPhase;
    this.statusSummary = descriptor.statusSummary;
  }

  public getStatus(): DeploymentStatus {
    return {
      connectorId: this.id,
      availability: this.availability,
      plannedPhase: this.plannedPhase,
      summary: this.statusSummary,
    };
  }

  public validateConfig(
    config: DeploymentTargetConfig
  ): DeploymentValidationResult {
    const issues: string[] = [];
    if (!config.targetName.trim()) {
      issues.push("Target name is required.");
    }
    if (this.availability === "contract-only") {
      issues.push(
        `${this.name} deployment execution is scheduled for ${this.plannedPhase}.`
      );
    }
    return {
      valid: issues.length === 0,
      connectorId: this.id,
      issues,
    };
  }

  public async planDeployment(
    project: Project,
    config: DeploymentTargetConfig
  ): Promise<DeploymentPlanResult> {
    if (this.kind === "self-hosted-export") {
      return {
        connectorId: this.id,
        projectId: project.id,
        availability: this.availability,
        steps: [
          "Export project files as a portable JSON bundle from the workspace.",
          "Extract files into a local directory or Git repository.",
          "Run the project build and deploy to your preferred host.",
        ],
        message: `Portable export is ready for "${project.name}" (target "${config.targetName || "local"}").`,
      };
    }

    return {
      connectorId: this.id,
      projectId: project.id,
      availability: this.availability,
      steps: [],
      message: `${this.name} connector is registered as a typed contract only. Automated deployment orchestration is planned for ${this.plannedPhase}.`,
    };
  }
}

export const BUILTIN_DEPLOYMENT_DESCRIPTORS: readonly DeploymentDescriptor[] = [
  {
    id: "self-hosted-export",
    name: "Self-Hosted / Portable Export",
    kind: "self-hosted-export",
    availability: "ready",
    plannedPhase: "Phase 1 (Export) · Phase 10 (Git)",
    statusSummary: "JSON project export available now · Full Git portability in Phase 10",
    capabilities: {
      staticSites: true,
      serverFunctions: true,
      customDomains: true,
      previewDeployments: false,
      portableExport: true,
      requiresExternalAccount: false,
      notes:
        "Zero vendor lock-in. Export project source files directly and deploy anywhere you control.",
    },
  },
  {
    id: "vercel",
    name: "Vercel",
    kind: "vercel",
    availability: "contract-only",
    plannedPhase: "Phase 9",
    statusSummary: "Contract registered · Deployment adapter planned for Phase 9",
    capabilities: {
      staticSites: true,
      serverFunctions: true,
      customDomains: true,
      previewDeployments: true,
      portableExport: false,
      requiresExternalAccount: true,
      notes: "Optional hosting integration; requires user-managed Vercel credentials.",
    },
  },
  {
    id: "netlify",
    name: "Netlify",
    kind: "netlify",
    availability: "contract-only",
    plannedPhase: "Phase 9",
    statusSummary: "Contract registered · Deployment adapter planned for Phase 9",
    capabilities: {
      staticSites: true,
      serverFunctions: true,
      customDomains: true,
      previewDeployments: true,
      portableExport: false,
      requiresExternalAccount: true,
      notes: "Optional hosting integration; requires user-managed Netlify credentials.",
    },
  },
  {
    id: "cloudflare",
    name: "Cloudflare Pages / Workers",
    kind: "cloudflare",
    availability: "contract-only",
    plannedPhase: "Phase 9",
    statusSummary: "Contract registered · Deployment adapter planned for Phase 9",
    capabilities: {
      staticSites: true,
      serverFunctions: true,
      customDomains: true,
      previewDeployments: true,
      portableExport: false,
      requiresExternalAccount: true,
      notes: "Optional edge hosting integration; requires user-managed Cloudflare account.",
    },
  },
];

export function createDefaultDeploymentConnectorRegistry(): DeploymentConnectorRegistry {
  const registry = new DeploymentConnectorRegistry();
  for (const descriptor of BUILTIN_DEPLOYMENT_DESCRIPTORS) {
    registry.register(new ContractDeploymentConnector(descriptor));
  }
  return registry;
}
