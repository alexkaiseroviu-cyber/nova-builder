import type {
  DeploymentProviderSummary,
  DeploymentTargetConfig,
  DeploymentValidationResult,
  ExecuteDeploymentRequest,
  GeneratedDeployArtifact,
} from "../../../src/core/deployment/contracts.js";
import type {
  ServerDeploymentContext,
  ServerDeploymentProvider,
} from "../types.js";
import {
  generateDockerfile,
  generateDockerCompose,
  isStaticRuntimeKind,
} from "../../shared/dockerTemplates.js";

export class DockerComposeDeploymentProvider implements ServerDeploymentProvider {
  public readonly id = "docker-compose";
  public readonly name = "Docker Compose / Self-Hosted";
  public readonly kind = "docker-compose" as const;
  public readonly credentialEnvVars = [] as const;
  public readonly capabilities = {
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
      "Produces self-hosted Dockerfile + docker-compose.yml (SQLite or PostgreSQL). Does not execute remote deployments.",
  };

  public getSummary(): DeploymentProviderSummary {
    return {
      id: this.id,
      name: this.name,
      kind: this.kind,
      availability: "ready",
      authenticated: true,
      credentialEnvVars: [],
      capabilities: this.capabilities,
      summary:
        "Ready · Generates self-hosted Dockerfile, docker-compose.yml, and .env.example",
    };
  }

  public validateConfig(
    config: DeploymentTargetConfig
  ): DeploymentValidationResult {
    const issues: string[] = [];
    if (!config.targetName.trim()) {
      issues.push("Container stack name (targetName) is required.");
    }
    return { valid: issues.length === 0, connectorId: this.id, issues, warnings: [] };
  }

  public prepareArtifacts(
    request: ExecuteDeploymentRequest,
    ctx: ServerDeploymentContext
  ): {
    artifacts: GeneratedDeployArtifact[];
    instructions: string[];
    summary: string;
  } {
    const slug = request.config.targetName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, "-");
    const dbEngine = request.config.databaseEngine ?? "postgresql";
    const isStatic = isStaticRuntimeKind(ctx.runtimeKind);

    const dockerfile = generateDockerfile({ staticSite: isStatic });
    const compose = generateDockerCompose({
      slug,
      databaseEngine: dbEngine,
      staticSite: isStatic,
      profile: "deployment-provider",
    });

    const artifacts: GeneratedDeployArtifact[] = [
      { path: "Dockerfile", content: dockerfile, description: "Production Dockerfile" },
      {
        path: "docker-compose.yml",
        content: compose,
        description: `Docker Compose stack (${dbEngine})`,
      },
    ];

    return {
      artifacts,
      instructions: [
        "Export the portable project ZIP with Docker files enabled.",
        "Copy .env.example to .env and set strong production secrets (SESSION_SECRET, DATABASE_URL).",
        "Run: docker compose up --build -d",
      ],
      summary: `Prepared Docker Compose package for "${slug}" (${dbEngine}). Not executed remotely.`,
    };
  }
}
