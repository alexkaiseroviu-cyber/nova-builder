import type {
  DeploymentLogEntry,
  DeploymentProviderSummary,
  DeploymentRecord,
  DeploymentTargetConfig,
  DeploymentValidationResult,
  ExecuteDeploymentRequest,
  GeneratedDeployArtifact,
} from "../../../src/core/deployment/contracts.js";
import { readConfiguredCredential, redactSecrets } from "../../env.js";
import { assertSafeExternalUrl } from "../../ssrfGuard.js";
import type {
  ServerDeploymentContext,
  ServerDeploymentProvider,
} from "../types.js";

const RENDER_API_BASE = "https://api.render.com/v1";

export class RenderDeploymentProvider implements ServerDeploymentProvider {
  public readonly id = "render";
  public readonly name = "Render";
  public readonly kind = "render" as const;
  public readonly credentialEnvVars = ["RENDER_API_KEY"] as const;
  public readonly capabilities = {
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
      "Generates render.yaml Blueprint now; triggers Render API service deployment when RENDER_API_KEY is set.",
  };

  public getSummary(
    env: Record<string, string | undefined>
  ): DeploymentProviderSummary {
    const hasKey = Boolean(readConfiguredCredential("RENDER_API_KEY", env));
    return {
      id: this.id,
      name: this.name,
      kind: this.kind,
      availability: hasKey ? "ready" : "unconfigured",
      authenticated: hasKey,
      credentialEnvVars: [...this.credentialEnvVars],
      capabilities: this.capabilities,
      summary: hasKey
        ? "Server-side RENDER_API_KEY detected · Ready for Render API operations"
        : "RENDER_API_KEY not set in gateway .env · Blueprint preparation available, live deploy requires server API key",
    };
  }

  public validateConfig(
    config: DeploymentTargetConfig,
    env: Record<string, string | undefined>
  ): DeploymentValidationResult {
    const issues: string[] = [];
    const warnings: string[] = [];
    if (!config.targetName.trim()) {
      issues.push("Render service name or service ID (targetName) is required.");
    }
    if (!readConfiguredCredential("RENDER_API_KEY", env)) {
      warnings.push(
        "RENDER_API_KEY is not configured in gateway .env. Blueprint export (render.yaml) is available without credentials."
      );
    }
    return { valid: issues.length === 0, connectorId: this.id, issues, warnings };
  }

  public prepareArtifacts(
    request: ExecuteDeploymentRequest,
    ctx: ServerDeploymentContext
  ): {
    artifacts: GeneratedDeployArtifact[];
    instructions: string[];
    summary: string;
  } {
    const name = request.config.targetName.trim().toLowerCase().replace(/[^a-z0-9-]/g, "-");
    const dbEngine = request.config.databaseEngine ?? "postgresql";
    const isStatic = ctx.runtimeKind === "static-web" || ctx.runtimeKind === "vite-react";

    const yaml = isStatic
      ? `services:
  - type: web
    name: ${name}
    runtime: static
    buildCommand: npm install && npm run build
    staticPublishPath: ./dist
`
      : `services:
  - type: web
    name: ${name}
    runtime: node
    plan: free
    buildCommand: npm install
    startCommand: npm start
    healthCheckPath: /api/health
    envVars:
      - key: NODE_ENV
        value: production
      - key: SESSION_SECRET
        generateValue: true${
          dbEngine === "postgresql"
            ? `
      - key: DATABASE_URL
        fromDatabase:
          name: ${name}-db
          property: connectionString

databases:
  - name: ${name}-db
    plan: free
`
            : "\n"
        }`;

    return {
      artifacts: [
        {
          path: "render.yaml",
          content: yaml,
          description: "Render Blueprint manifest",
        },
      ],
      instructions: [
        "Export your project ZIP, push to a Git repository, and connect it via Render Blueprints.",
        "Or set RENDER_API_KEY in the gateway .env and specify an existing Render service ID (srv-...) as targetName to trigger a live deploy.",
      ],
      summary: `Prepared render.yaml Blueprint for "${name}" (deployment NOT executed remotely).`,
    };
  }

  public async executeRemoteDeploy(
    request: ExecuteDeploymentRequest,
    ctx: ServerDeploymentContext,
    appendLog: (level: DeploymentLogEntry["level"], message: string) => void
  ): Promise<{
    state: DeploymentRecord["state"];
    deploymentUrl: string | null;
    providerDeploymentId: string | null;
    summary: string;
    errorMessage: string | null;
  }> {
    const apiKey = readConfiguredCredential("RENDER_API_KEY", ctx.env);
    if (!apiKey) {
      return {
        state: "failed",
        deploymentUrl: null,
        providerDeploymentId: null,
        summary: "Render authentication failed: RENDER_API_KEY is not configured.",
        errorMessage: "Missing server-side RENDER_API_KEY.",
      };
    }

    const serviceId = request.config.targetName.trim();
    const endpoint = `${RENDER_API_BASE}/services/${encodeURIComponent(serviceId)}/deploys`;
    await assertSafeExternalUrl(endpoint, this.id);

    appendLog("info", `Triggering Render deployment for service ${serviceId}...`);
    const res = await ctx.fetchImpl(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ clearCache: "do_not_clear" }),
    });

    const rawText = await res.text();
    const safeText = redactSecrets(rawText, ctx.env, ctx.extraSecrets);

    if (!res.ok) {
      appendLog("error", `Render API returned HTTP ${res.status}: ${safeText.slice(0, 300)}`);
      return {
        state: "failed",
        deploymentUrl: null,
        providerDeploymentId: null,
        summary: `Render deployment trigger failed (HTTP ${res.status}).`,
        errorMessage: safeText.slice(0, 300),
      };
    }

    const data = JSON.parse(rawText) as { id?: string; status?: string };
    const status = (data.status ?? "created").toLowerCase();
    const state: DeploymentRecord["state"] =
      status === "live"
        ? "succeeded"
        : status.includes("fail")
          ? "failed"
          : "deploying";

    return {
      state,
      deploymentUrl: null,
      providerDeploymentId: data.id ?? null,
      summary: `Render deploy ${data.id ?? ""} triggered (status: ${status}).`,
      errorMessage: null,
    };
  }
}
