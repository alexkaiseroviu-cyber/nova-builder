import type {
  DeploymentLogEntry,
  DeploymentProviderSummary,
  DeploymentRecord,
  DeploymentTargetConfig,
  DeploymentValidationResult,
  ExecuteDeploymentRequest,
  GeneratedDeployArtifact,
} from "../../../src/core/deployment/contracts.js";
import { createHash } from "node:crypto";
import { classifyExcludedExportPath } from "../../../src/core/export/contracts.js";
import { readConfiguredCredential, redactSecrets } from "../../env.js";
import { assertSafeExternalUrl } from "../../ssrfGuard.js";
import type {
  PreparedDeploymentArtifacts,
  ServerDeploymentContext,
  ServerDeploymentProvider,
} from "../types.js";

const CLOUDFLARE_API_BASE = "https://api.cloudflare.com/client/v4";

export class CloudflareDeploymentProvider implements ServerDeploymentProvider {
  public readonly id = "cloudflare";
  public readonly name = "Cloudflare Pages / Workers";
  public readonly kind = "cloudflare" as const;
  public readonly credentialEnvVars = [
    "CLOUDFLARE_API_TOKEN",
    "CLOUDFLARE_ACCOUNT_ID",
  ] as const;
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
      "Generates wrangler.toml now; live deploys use Cloudflare Pages Direct Upload (multipart manifest + file assets) when server-side credentials are set.",
  };

  public getSummary(
    env: Record<string, string | undefined>
  ): DeploymentProviderSummary {
    const hasToken = Boolean(
      readConfiguredCredential("CLOUDFLARE_API_TOKEN", env)
    );
    const hasAccount = Boolean(
      readConfiguredCredential("CLOUDFLARE_ACCOUNT_ID", env)
    );
    const authenticated = hasToken && hasAccount;
    return {
      id: this.id,
      name: this.name,
      kind: this.kind,
      availability: authenticated ? "ready" : "unconfigured",
      authenticated,
      credentialEnvVars: [...this.credentialEnvVars],
      capabilities: this.capabilities,
      summary: authenticated
        ? "Cloudflare server-side credentials detected · Ready for Cloudflare Pages API"
        : "CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID not set · wrangler.toml preparation available",
    };
  }

  public validateConfig(
    config: DeploymentTargetConfig,
    env: Record<string, string | undefined>
  ): DeploymentValidationResult {
    const issues: string[] = [];
    const warnings: string[] = [];
    if (!config.targetName.trim()) {
      issues.push("Cloudflare Pages project name (targetName) is required.");
    } else if (!/^[a-z0-9][a-z0-9-]{0,57}$/i.test(config.targetName.trim())) {
      issues.push("Cloudflare project name must be lowercase alphanumeric and hyphens.");
    }
    if (
      !readConfiguredCredential("CLOUDFLARE_API_TOKEN", env) ||
      !readConfiguredCredential("CLOUDFLARE_ACCOUNT_ID", env)
    ) {
      warnings.push(
        "Cloudflare server credentials are not configured. Preparation (wrangler.toml) works without credentials."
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
    const name = request.config.targetName.trim().toLowerCase();
    const outDir =
      ctx.runtimeKind === "fullstack-react-node" ? "./frontend/dist" : "./dist";
    const wranglerToml = `name = "${name}"
compatibility_date = "2026-01-01"
pages_build_output_dir = "${outDir}"

[vars]
NODE_ENV = "production"
`;

    return {
      artifacts: [
        {
          path: "wrangler.toml",
          content: wranglerToml,
          description: "Cloudflare Pages / Wrangler configuration",
        },
      ],
      instructions: [
        "Export the portable ZIP, install Wrangler ('npx wrangler'), and run 'npx wrangler pages deploy " +
          outDir +
          " --project-name=" +
          name +
          "'.",
        "Note: Node.js + node:sqlite backends cannot run directly inside Cloudflare Workers isolates; pair Cloudflare Pages with an external API/PostgreSQL host for full-stack apps.",
      ],
      summary: `Prepared wrangler.toml for "${name}" (deployment NOT executed remotely).`,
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
    const token = readConfiguredCredential("CLOUDFLARE_API_TOKEN", ctx.env);
    const accountId = readConfiguredCredential("CLOUDFLARE_ACCOUNT_ID", ctx.env);
    if (!token || !accountId) {
      return {
        state: "failed",
        deploymentUrl: null,
        providerDeploymentId: null,
        summary: "Cloudflare authentication failed: missing server credentials.",
        errorMessage: "Missing CLOUDFLARE_API_TOKEN or CLOUDFLARE_ACCOUNT_ID.",
      };
    }

    const projectName = request.config.targetName.trim().toLowerCase();
    const endpoint = `${CLOUDFLARE_API_BASE}/accounts/${encodeURIComponent(accountId)}/pages/projects/${encodeURIComponent(projectName)}/deployments`;
    await assertSafeExternalUrl(endpoint, this.id);

    // Collect uploadable files: project files (minus secrets/build output) + generated artifacts.
    const collected = new Map<string, string>();
    let excludedCount = 0;
    for (const f of request.files) {
      const p = f.path.replace(/\\/g, "/").replace(/^\.\//, "");
      if (classifyExcludedExportPath(p)) {
        excludedCount += 1;
        continue;
      }
      if (!collected.has(p)) collected.set(p, f.content);
    }
    for (const artifact of prepared?.artifacts ?? []) {
      const p = artifact.path.replace(/\\/g, "/").replace(/^\.\//, "");
      if (!collected.has(p) && !classifyExcludedExportPath(p)) {
        collected.set(p, artifact.content);
      }
    }
    if (collected.size === 0) {
      appendLog("error", "No uploadable project files were provided for Cloudflare Pages Direct Upload.");
      return {
        state: "failed",
        deploymentUrl: null,
        providerDeploymentId: null,
        summary: "Cloudflare deployment failed: no uploadable project files.",
        errorMessage: "No uploadable project files.",
      };
    }

    // Cloudflare Pages Direct Upload: multipart/form-data with a JSON manifest
    // mapping "/path" -> SHA-256 content hash, plus one file part per asset keyed by its hash.
    const manifest: Record<string, string> = {};
    const form = new FormData();
    const partsByHash = new Map<string, { path: string; content: string }>();
    for (const [p, content] of collected) {
      const hash = createHash("sha256").update(content, "utf8").digest("hex");
      manifest["/" + p] = hash;
      if (!partsByHash.has(hash)) partsByHash.set(hash, { path: p, content });
    }
    form.append("manifest", JSON.stringify(manifest));
    for (const [hash, part] of partsByHash) {
      form.append(
        hash,
        new Blob([part.content], { type: "application/octet-stream" }),
        part.path
      );
    }
    const branch = request.config.environment === "production" ? "main" : "preview";
    form.append("branch", branch);

    if (excludedCount > 0) {
      appendLog(
        "info",
        "Excluded " + excludedCount + " secret/build/dependency file(s) from the Cloudflare upload."
      );
    }
    appendLog(
      "info",
      'Submitting Cloudflare Pages Direct Upload for "' +
        projectName +
        '" with ' +
        collected.size +
        " file(s) (branch " +
        branch +
        ")..."
    );
    // Do not set Content-Type manually: fetch adds the multipart boundary.
    const res = await ctx.fetchImpl(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
      },
      body: form,
    });

    const rawText = await res.text();
    const safeText = redactSecrets(rawText, ctx.env, ctx.extraSecrets);

    if (!res.ok) {
      appendLog("error", `Cloudflare API returned HTTP ${res.status}: ${safeText.slice(0, 300)}`);
      return {
        state: "failed",
        deploymentUrl: null,
        providerDeploymentId: null,
        summary: `Cloudflare deployment failed (HTTP ${res.status}).`,
        errorMessage: safeText.slice(0, 300),
      };
    }

    const data = JSON.parse(rawText) as {
      result?: { id?: string; url?: string; latest_stage?: { status?: string } };
    };
    const depUrl = data.result?.url ?? null;
    const stageStatus = data.result?.latest_stage?.status ?? "active";
    const state: DeploymentRecord["state"] =
      stageStatus === "success"
        ? "succeeded"
        : stageStatus === "failure"
          ? "failed"
          : "deploying";

    return {
      state,
      deploymentUrl: depUrl,
      providerDeploymentId: data.result?.id ?? null,
      summary: `Cloudflare Pages deployment ${data.result?.id ?? ""} is ${state}.`,
      errorMessage: null,
    };
  }
}
