import type {
  DeploymentLogEntry,
  DeploymentProviderSummary,
  DeploymentRecord,
  DeploymentTargetConfig,
  DeploymentValidationResult,
  ExecuteDeploymentRequest,
  GeneratedDeployArtifact,
} from "../../../src/core/deployment/contracts.js";
import { classifyExcludedExportPath } from "../../../src/core/export/contracts.js";
import { readConfiguredCredential, redactSecrets } from "../../env.js";
import { assertSafeExternalUrl } from "../../ssrfGuard.js";
import type {
  PreparedDeploymentArtifacts,
  ServerDeploymentContext,
  ServerDeploymentProvider,
} from "../types.js";

const VERCEL_API_BASE = "https://api.vercel.com";

export class VercelDeploymentProvider implements ServerDeploymentProvider {
  public readonly id = "vercel";
  public readonly name = "Vercel";
  public readonly kind = "vercel" as const;
  public readonly credentialEnvVars = ["VERCEL_TOKEN"] as const;
  public readonly capabilities = {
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
      "Generates vercel.json now; executes live Vercel API v13 deployment when server-side VERCEL_TOKEN is set.",
  };

  public getSummary(
    env: Record<string, string | undefined>
  ): DeploymentProviderSummary {
    const hasToken = Boolean(readConfiguredCredential("VERCEL_TOKEN", env));
    return {
      id: this.id,
      name: this.name,
      kind: this.kind,
      availability: hasToken ? "ready" : "unconfigured",
      authenticated: hasToken,
      credentialEnvVars: [...this.credentialEnvVars],
      capabilities: this.capabilities,
      summary: hasToken
        ? "Server-side VERCEL_TOKEN detected · Ready for live Vercel API deployments"
        : "VERCEL_TOKEN not set in gateway .env · Manifest preparation available, live deploy requires server token",
    };
  }

  public validateConfig(
    config: DeploymentTargetConfig,
    env: Record<string, string | undefined>
  ): DeploymentValidationResult {
    const issues: string[] = [];
    const warnings: string[] = [];
    if (!config.targetName.trim()) {
      issues.push("Vercel project name (targetName) is required.");
    } else if (!/^[a-z0-9][a-z0-9._-]{0,99}$/i.test(config.targetName.trim())) {
      issues.push("Vercel project name contains invalid characters.");
    }
    if (!readConfiguredCredential("VERCEL_TOKEN", env)) {
      warnings.push(
        "VERCEL_TOKEN is not configured in gateway .env. Use 'Prepare Config' or configure VERCEL_TOKEN on the gateway server."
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
    const isFullStack = ctx.runtimeKind === "fullstack-react-node";
    const vercelConfig: Record<string, unknown> = {
      $schema: "https://openapi.vercel.sh/vercel.json",
      framework: ctx.runtimeKind === "static-web" ? null : "vite",
      buildCommand:
        ctx.runtimeKind === "static-web" ? "" : "npm run build",
      outputDirectory: isFullStack ? "frontend/dist" : "dist",
      rewrites: isFullStack
        ? [{ source: "/api/(.*)", destination: "/api/$1" }]
        : [{ source: "/(.*)", destination: "/index.html" }],
    };

    const artifacts: GeneratedDeployArtifact[] = [
      {
        path: "vercel.json",
        content: JSON.stringify(vercelConfig, null, 2) + "\n",
        description: "Validated Vercel deployment configuration",
      },
    ];

    return {
      artifacts,
      instructions: [
        "Set VERCEL_TOKEN in your local NOVA gateway .env for direct API deployment, or run 'npx vercel' inside the exported ZIP.",
        "Configure backend secrets (SESSION_SECRET, DATABASE_URL) in the Vercel Project Environment Variables dashboard.",
        "Never commit .env files or raw tokens to Git.",
      ],
      summary: `Prepared vercel.json for "${request.config.targetName}" (deployment NOT executed remotely).`,
    };
  }

  public async executeRemoteDeploy(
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
  }> {
    const token = readConfiguredCredential("VERCEL_TOKEN", ctx.env);
    if (!token) {
      return {
        state: "failed",
        deploymentUrl: null,
        providerDeploymentId: null,
        summary: "Vercel authentication failed: VERCEL_TOKEN is not configured on the gateway server.",
        errorMessage: "Missing server-side VERCEL_TOKEN.",
      };
    }

    const endpoint = `${VERCEL_API_BASE}/v13/deployments`;
    await assertSafeExternalUrl(endpoint, this.id);

    const uploadFiles: { file: string; data: string }[] = [];
    const seen = new Set<string>();
    let excludedCount = 0;
    for (const f of request.files) {
      const p = f.path.replace(/\\/g, "/").replace(/^\.\//, "");
      if (classifyExcludedExportPath(p)) {
        excludedCount += 1;
        continue;
      }
      if (seen.has(p)) continue;
      seen.add(p);
      uploadFiles.push({ file: p, data: f.content });
    }
    // Include generated deployment config (e.g. vercel.json) unless the project already ships one
    let generatedAdded = 0;
    for (const artifact of prepared?.artifacts ?? []) {
      const p = artifact.path.replace(/\\/g, "/").replace(/^\.\//, "");
      if (seen.has(p) || classifyExcludedExportPath(p)) continue;
      seen.add(p);
      uploadFiles.push({ file: p, data: artifact.content });
      generatedAdded += 1;
    }
    const safeFiles = uploadFiles;
    if (excludedCount > 0) {
      appendLog(
        "info",
        "Excluded " + excludedCount + " secret/build/dependency file(s) from the Vercel upload."
      );
    }
    if (generatedAdded > 0) {
      appendLog("info", "Added " + generatedAdded + " generated deployment config file(s) to the upload.");
    }

    appendLog("info", `Submitting ${safeFiles.length} files to Vercel API v13...`);

    const res = await ctx.fetchImpl(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: request.config.targetName.trim().toLowerCase(),
        target: request.config.environment === "production" ? "production" : undefined,
        files: safeFiles,
      }),
    });

    const rawText = await res.text();
    const safeText = redactSecrets(rawText, ctx.env, ctx.extraSecrets);

    if (!res.ok) {
      appendLog("error", `Vercel API returned HTTP ${res.status}: ${safeText.slice(0, 300)}`);
      return {
        state: "failed",
        deploymentUrl: null,
        providerDeploymentId: null,
        summary: `Vercel deployment failed (HTTP ${res.status}).`,
        errorMessage: safeText.slice(0, 300),
      };
    }

    const data = JSON.parse(rawText) as {
      id?: string;
      url?: string;
      readyState?: string;
    };
    const depUrl = data.url
      ? data.url.startsWith("https://")
        ? data.url
        : `https://${data.url}`
      : null;
    const readyState = (data.readyState ?? "QUEUED").toUpperCase();
    const state: DeploymentRecord["state"] =
      readyState === "READY"
        ? "succeeded"
        : readyState === "ERROR"
          ? "failed"
          : readyState === "CANCELED"
            ? "cancelled"
            : readyState === "BUILDING"
              ? "building"
              : "queued";

    appendLog("info", `Vercel deployment created: id=${data.id ?? "unknown"} state=${readyState}`);

    return {
      state,
      deploymentUrl: depUrl,
      providerDeploymentId: data.id ?? null,
      summary: `Vercel deployment ${data.id ?? ""} is ${state}.`,
      errorMessage: state === "failed" ? "Vercel reported ERROR readyState." : null,
    };
  }

  public async pollStatus(
    record: DeploymentRecord,
    ctx: ServerDeploymentContext
  ): Promise<{
    state: DeploymentRecord["state"];
    deploymentUrl: string | null;
    summary: string;
  }> {
    const token = readConfiguredCredential("VERCEL_TOKEN", ctx.env);
    if (!token || !record.providerDeploymentId) {
      return {
        state: "status-unavailable",
        deploymentUrl: record.deploymentUrl,
        summary: "Unable to poll Vercel status (missing token or deployment ID).",
      };
    }
    const endpoint = `${VERCEL_API_BASE}/v13/deployments/${encodeURIComponent(record.providerDeploymentId)}`;
    await assertSafeExternalUrl(endpoint, this.id);
    const res = await ctx.fetchImpl(endpoint, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      return {
        state: "status-unavailable",
        deploymentUrl: record.deploymentUrl,
        summary: `Vercel status poll returned HTTP ${res.status}.`,
      };
    }
    const data = (await res.json()) as { readyState?: string; url?: string };
    const rs = (data.readyState ?? "").toUpperCase();
    const state: DeploymentRecord["state"] =
      rs === "READY"
        ? "succeeded"
        : rs === "ERROR"
          ? "failed"
          : rs === "CANCELED"
            ? "cancelled"
            : rs === "BUILDING"
              ? "building"
              : "queued";
    const depUrl = data.url
      ? data.url.startsWith("https://")
        ? data.url
        : `https://${data.url}`
      : record.deploymentUrl;
    return {
      state,
      deploymentUrl: depUrl,
      summary: `Vercel status: ${rs || "UNKNOWN"}.`,
    };
  }

  public async cancelDeployment(
    record: DeploymentRecord,
    ctx: ServerDeploymentContext
  ): Promise<{ cancelled: boolean; summary: string }> {
    const token = readConfiguredCredential("VERCEL_TOKEN", ctx.env);
    if (!token || !record.providerDeploymentId) {
      return {
        cancelled: false,
        summary: "Cannot cancel Vercel deployment without server token and deployment ID.",
      };
    }
    const endpoint = `${VERCEL_API_BASE}/v12/deployments/${encodeURIComponent(record.providerDeploymentId)}/cancel`;
    await assertSafeExternalUrl(endpoint, this.id);
    const res = await ctx.fetchImpl(endpoint, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${token}` },
    });
    return {
      cancelled: res.ok,
      summary: res.ok
        ? `Vercel deployment ${record.providerDeploymentId} cancelled.`
        : `Vercel cancel returned HTTP ${res.status}.`,
    };
  }
}
