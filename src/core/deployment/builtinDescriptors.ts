import type { Project } from "../projects/models.js";
import type {
  DeploymentAvailability,
  DeploymentCapabilities,
  DeploymentConnector,
  DeploymentConnectorKind,
  DeploymentPlanResult,
  DeploymentStatus,
  DeploymentTargetConfig,
  DeploymentValidationResult,
} from "./contracts.js";
import { DeploymentConnectorRegistry } from "./registry.js";

interface DeploymentDescriptor {
  id: string;
  name: string;
  kind: DeploymentConnectorKind;
  availability: DeploymentAvailability;
  plannedPhase: string;
  statusSummary: string;
  credentialEnvVars: string[];
  capabilities: DeploymentCapabilities;
}

class BuiltinDeploymentConnector implements DeploymentConnector {
  public readonly id: string;
  public readonly name: string;
  public readonly kind: DeploymentConnectorKind;
  public readonly capabilities: DeploymentCapabilities;
  private readonly availability: DeploymentAvailability;
  private readonly plannedPhase: string;
  private readonly statusSummary: string;
  private readonly credentialEnvVars: string[];

  constructor(descriptor: DeploymentDescriptor) {
    this.id = descriptor.id;
    this.name = descriptor.name;
    this.kind = descriptor.kind;
    this.capabilities = descriptor.capabilities;
    this.availability = descriptor.availability;
    this.plannedPhase = descriptor.plannedPhase;
    this.statusSummary = descriptor.statusSummary;
    this.credentialEnvVars = descriptor.credentialEnvVars;
  }

  public getStatus(): DeploymentStatus {
    return {
      connectorId: this.id,
      availability: this.availability,
      plannedPhase: this.plannedPhase,
      summary: this.statusSummary,
      authenticated: !this.capabilities.requiresExternalAccount,
      credentialEnvVars: this.credentialEnvVars,
    };
  }

  public validateConfig(
    config: DeploymentTargetConfig
  ): DeploymentValidationResult {
    const issues: string[] = [];
    const warnings: string[] = [];
    const targetName = config.targetName.trim();
    if (!targetName) {
      issues.push("Target name is required.");
    } else if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]?$/i.test(targetName)) {
      issues.push(
        "Target name must use alphanumeric characters and hyphens (2-63 chars)."
      );
    }
    if (
      config.customDomain &&
      !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(config.customDomain.trim())
    ) {
      issues.push("Custom domain must be a valid hostname (e.g. app.example.com).");
    }
    if (this.availability === "unconfigured") {
      warnings.push(
        `${this.name} server-side credentials (${this.credentialEnvVars.join(", ")}) are not configured. Preparation/manifest export is available; live remote execution requires server-side gateway credentials.`
      );
    }
    return {
      valid: issues.length === 0,
      connectorId: this.id,
      issues,
      warnings,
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
          "Export project files as a validated portable ZIP archive (excluding secrets and local DB files).",
          "Extract the archive into a clean directory and install dependencies.",
          "Configure environment variables from .env.example and start or build independently.",
        ],
        message: `Portable ZIP export is ready for "${project.name}" (target "${config.targetName || "local"}").`,
      };
    }

    if (this.kind === "docker-compose") {
      return {
        connectorId: this.id,
        projectId: project.id,
        availability: this.availability,
        steps: [
          "Generate validated multi-stage Dockerfile and docker-compose.yml (optional PostgreSQL service).",
          "Review .env.example and populate production secrets outside source control.",
          "Run docker compose up --build on your self-hosted server.",
        ],
        message: `Docker Compose deployment package preparation is ready for "${project.name}".`,
      };
    }

    return {
      connectorId: this.id,
      projectId: project.id,
      availability: this.availability,
      steps: [
        `Validate project configuration and generate ${this.name} deployment manifest.`,
        `Verify server-side gateway credentials (${this.credentialEnvVars.join(", ")}).`,
        `Execute deployment via ${this.name} API or export provider-ready configuration.`,
      ],
      message: `${this.name} supports manifest preparation now and direct API deployment when server-side credentials are configured.`,
    };
  }
}

export const BUILTIN_DEPLOYMENT_DESCRIPTORS: readonly DeploymentDescriptor[] = [
  {
    id: "self-hosted-export",
    name: "Self-Hosted / Portable ZIP Export",
    kind: "self-hosted-export",
    availability: "ready",
    plannedPhase: "Phase 7",
    statusSummary:
      "Portable ZIP project export available with manifest verification and secret exclusion",
    credentialEnvVars: [],
    capabilities: {
      staticSites: true,
      serverFunctions: true,
      customDomains: true,
      previewDeployments: false,
      portableExport: true,
      requiresExternalAccount: false,
      supportsDirectApiDeploy: false,
      supportsCancellation: false,
      supportsRollback: false,
      supportsConfigGeneration: true,
      notes:
        "Zero vendor lock-in. Export complete source, migrations, .env.example, and optional Docker/CI files as a portable ZIP.",
    },
  },
  {
    id: "docker-compose",
    name: "Docker Compose / Self-Hosted",
    kind: "docker-compose",
    availability: "ready",
    plannedPhase: "Phase 7",
    statusSummary:
      "Generates validated Dockerfile, docker-compose.yml (SQLite or PostgreSQL), and deployment instructions",
    credentialEnvVars: [],
    capabilities: {
      staticSites: true,
      serverFunctions: true,
      customDomains: true,
      previewDeployments: false,
      portableExport: true,
      requiresExternalAccount: false,
      supportsDirectApiDeploy: false,
      supportsCancellation: false,
      supportsRollback: false,
      supportsConfigGeneration: true,
      notes:
        "Self-hosted container workflow with optional PostgreSQL service. Prepares validated manifests without executing remote deploys.",
    },
  },
  {
    id: "vercel",
    name: "Vercel",
    kind: "vercel",
    availability: "unconfigured",
    plannedPhase: "Phase 7",
    statusSummary:
      "Generates vercel.json now · Direct Vercel API v13 deploy when VERCEL_TOKEN is set in gateway .env",
    credentialEnvVars: ["VERCEL_TOKEN"],
    capabilities: {
      staticSites: true,
      serverFunctions: true,
      customDomains: true,
      previewDeployments: true,
      portableExport: false,
      requiresExternalAccount: true,
      supportsDirectApiDeploy: true,
      supportsCancellation: true,
      supportsRollback: false,
      supportsConfigGeneration: true,
      notes:
        "Requires server-side VERCEL_TOKEN in gateway .env for live deployment. Manifest preparation works without credentials.",
    },
  },
  {
    id: "render",
    name: "Render",
    kind: "render",
    availability: "unconfigured",
    plannedPhase: "Phase 7",
    statusSummary:
      "Generates render.yaml Blueprint now · Direct Render API deploy when RENDER_API_KEY is set in gateway .env",
    credentialEnvVars: ["RENDER_API_KEY"],
    capabilities: {
      staticSites: true,
      serverFunctions: true,
      customDomains: true,
      previewDeployments: true,
      portableExport: false,
      requiresExternalAccount: true,
      supportsDirectApiDeploy: true,
      supportsCancellation: false,
      supportsRollback: false,
      supportsConfigGeneration: true,
      notes:
        "Full-stack web service + PostgreSQL Blueprint support. Requires server-side RENDER_API_KEY for live API triggers.",
    },
  },
  {
    id: "cloudflare",
    name: "Cloudflare Pages / Workers",
    kind: "cloudflare",
    availability: "unconfigured",
    plannedPhase: "Phase 7",
    statusSummary:
      "Generates wrangler.toml now · Direct Cloudflare API verification when CLOUDFLARE_API_TOKEN & CLOUDFLARE_ACCOUNT_ID are set",
    credentialEnvVars: ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"],
    capabilities: {
      staticSites: true,
      serverFunctions: true,
      customDomains: true,
      previewDeployments: true,
      portableExport: false,
      requiresExternalAccount: true,
      supportsDirectApiDeploy: true,
      supportsCancellation: false,
      supportsRollback: false,
      supportsConfigGeneration: true,
      notes:
        "Edge static/worker deployment. Requires server-side CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID for live deployment.",
    },
  },
];

export function createDefaultDeploymentConnectorRegistry(): DeploymentConnectorRegistry {
  const registry = new DeploymentConnectorRegistry();
  for (const descriptor of BUILTIN_DEPLOYMENT_DESCRIPTORS) {
    registry.register(new BuiltinDeploymentConnector(descriptor));
  }
  return registry;
}
