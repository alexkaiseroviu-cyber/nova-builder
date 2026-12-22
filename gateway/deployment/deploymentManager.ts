import { createHash, randomUUID } from "node:crypto";
import {
  normalizeDeploymentEnvironment,
  type DeploymentEnvironment,
  type DeploymentHealthCheckResult,
  type DeploymentLogEntry,
  type DeploymentManifest,
  type DeploymentProviderSummary,
  type DeploymentRecord,
  type DeploymentTargetConfig,
  type DeploymentValidationResult,
  type EnvironmentConfig,
  type EnvironmentSecretRef,
  type ExecuteDeploymentRequest,
  type PromoteDeploymentRequest,
  type RollbackDeploymentRequest,
} from "../../src/core/deployment/contracts.js";
import type { RuntimeFileInput } from "../../src/core/runtime/contracts.js";
import { detectProjectRuntime } from "../../src/core/runtime/compatibility.js";
import { isPlaceholderSecret, redactSecrets } from "../env.js";
import { fetchWithTimeout } from "../fetchWithTimeout.js";
import { assertSafeExternalUrl } from "../ssrfGuard.js";
import { CloudflareDeploymentProvider } from "./providers/cloudflareProvider.js";
import { DockerComposeDeploymentProvider } from "./providers/dockerComposeProvider.js";
import { RenderDeploymentProvider } from "./providers/renderProvider.js";
import { VercelDeploymentProvider } from "./providers/vercelProvider.js";
import type {
  DeploymentFetchFn,
  ServerDeploymentContext,
  ServerDeploymentProvider,
} from "./types.js";

const MAX_HISTORY = 30;
const SAFE_ENV_KEY_RE = /^[A-Z_][A-Z0-9_]{0,63}$/;

function computeFilesHash(files: readonly RuntimeFileInput[]): string {
  const hash = createHash("sha256");
  const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path));
  for (const f of sorted) {
    hash.update(f.path);
    hash.update("\0");
    hash.update(f.content);
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 16);
}

function buildRecoveryGuidance(message: string, providerName: string): string[] {
  const lower = message.toLowerCase();
  const tips: string[] = [];
  if (lower.includes("token") || lower.includes("credential") || lower.includes("auth") || lower.includes("401") || lower.includes("403")) {
    tips.push(`Verify server-side ${providerName} credentials in the gateway environment (never in frontend files).`);
  }
  if (lower.includes("timeout") || lower.includes("network") || lower.includes("econn") || lower.includes("fetch")) {
    tips.push("Check network connectivity and retry the deployment; your project files are preserved.");
  }
  if (lower.includes("confirm")) {
    tips.push("Explicit user confirmation is required before executing live remote deployments, promotions, or rollbacks.");
  }
  if (lower.includes("validation") || lower.includes("targetname") || lower.includes("config")) {
    tips.push("Review target name, environment settings, and required secret references before retrying.");
  }
  if (tips.length === 0) {
    tips.push(`Inspect the deployment logs above, fix any build or configuration issues, or roll back to a previous verified version.`);
  }
  return tips;
}

export class DeploymentManager {
  private readonly providers = new Map<string, ServerDeploymentProvider>();
  private readonly historyByProject = new Map<string, DeploymentRecord[]>();
  private readonly recordsById = new Map<string, DeploymentRecord>();
  private readonly filesByDeploymentId = new Map<string, RuntimeFileInput[]>();
  private readonly versionCounterByProject = new Map<string, number>();
  private readonly environmentsByProject = new Map<
    string,
    Record<DeploymentEnvironment, EnvironmentConfig>
  >();
  private readonly env: Record<string, string | undefined>;
  private readonly fetchImpl: DeploymentFetchFn;

  constructor(options?: {
    env?: Record<string, string | undefined>;
    fetchImpl?: DeploymentFetchFn;
  }) {
    this.env = options?.env ?? process.env;
    this.fetchImpl =
      options?.fetchImpl ??
      ((url, init) =>
        fetchWithTimeout(url, init ?? {}, {
          providerId: "deployment",
          timeoutMs: 25_000,
        }));

    this.register(new DockerComposeDeploymentProvider());
    this.register(new VercelDeploymentProvider());
    this.register(new RenderDeploymentProvider());
    this.register(new CloudflareDeploymentProvider());
  }

  public register(provider: ServerDeploymentProvider): void {
    this.providers.set(provider.id, provider);
  }

  public listProviders(): DeploymentProviderSummary[] {
    return Array.from(this.providers.values()).map((p) => {
      const summary = p.getSummary(this.env);
      return {
        ...summary,
        capabilities: {
          ...summary.capabilities,
          supportsPromotion: Boolean(p.executeRemoteDeploy),
          supportsRollback: Boolean(p.executeRemoteDeploy),
        },
      };
    });
  }

  public validateConfig(
    providerId: string,
    config: DeploymentTargetConfig
  ): DeploymentValidationResult {
    const provider = this.providers.get(providerId);
    if (!provider) {
      return {
        valid: false,
        connectorId: providerId,
        issues: [`Unknown deployment provider "${providerId}".`],
      };
    }
    const base = provider.validateConfig(config, this.env);
    const issues = [...base.issues];
    const warnings = [...(base.warnings ?? [])];

    if (config.secretRefs?.length) {
      for (const ref of config.secretRefs) {
        if (!SAFE_ENV_KEY_RE.test(ref.key) || !SAFE_ENV_KEY_RE.test(ref.refName)) {
          issues.push(`Invalid secret reference "${ref.key}" -> "${ref.refName}". Use UPPER_SNAKE_CASE names only (never paste secret values).`);
          continue;
        }
        const configured = Boolean(((val) => (val && !isPlaceholderSecret(val) ? val : null))(this.env[ref.refName]?.trim()));
        if (ref.required && !configured) {
          warnings.push(`Required secret reference "${ref.refName}" (for ${ref.key}) is not configured in gateway environment.`);
        }
      }
    }

    return {
      valid: issues.length === 0,
      connectorId: providerId,
      issues,
      warnings: warnings.length > 0 ? warnings : undefined,
    };
  }

  private ensureProjectEnvironments(
    projectId: string
  ): Record<DeploymentEnvironment, EnvironmentConfig> {
    let envs = this.environmentsByProject.get(projectId);
    if (!envs) {
      const now = new Date().toISOString();
      envs = {
        development: {
          environment: "development",
          targetName: `${projectId}-dev`,
          healthCheckPath: "/",
          publicEnv: { NODE_ENV: "development" },
          secretRefs: [],
          updatedAt: now,
        },
        staging: {
          environment: "staging",
          targetName: `${projectId}-staging`,
          healthCheckPath: "/",
          publicEnv: { NODE_ENV: "production", APP_ENV: "staging" },
          secretRefs: [],
          updatedAt: now,
        },
        production: {
          environment: "production",
          targetName: `${projectId}-prod`,
          healthCheckPath: "/",
          publicEnv: { NODE_ENV: "production", APP_ENV: "production" },
          secretRefs: [],
          updatedAt: now,
        },
      };
      this.environmentsByProject.set(projectId, envs);
    }
    return envs;
  }

  private enrichSecretRefs(refs: readonly EnvironmentSecretRef[]): EnvironmentSecretRef[] {
    return refs.map((ref) => ({
      key: ref.key,
      refName: ref.refName,
      required: ref.required,
      configuredOnGateway: Boolean(((val) => (val && !isPlaceholderSecret(val) ? val : null))(this.env[ref.refName]?.trim())),
    }));
  }

  public getEnvironments(projectId: string): EnvironmentConfig[] {
    const envs = this.ensureProjectEnvironments(projectId);
    return (["development", "staging", "production"] as const).map((key) => ({
      ...envs[key],
      publicEnv: { ...envs[key].publicEnv },
      secretRefs: this.enrichSecretRefs(envs[key].secretRefs),
    }));
  }

  public saveEnvironment(
    projectId: string,
    config: Omit<EnvironmentConfig, "updatedAt">
  ): EnvironmentConfig {
    const envs = this.ensureProjectEnvironments(projectId);
    const envKey = normalizeDeploymentEnvironment(config.environment);
    const sanitizedRefs: EnvironmentSecretRef[] = [];
    for (const ref of config.secretRefs ?? []) {
      if (!SAFE_ENV_KEY_RE.test(ref.key) || !SAFE_ENV_KEY_RE.test(ref.refName)) {
        throw new Error(
          `Invalid secret reference "${ref.key}" -> "${ref.refName}". Secret references must be UPPER_SNAKE_CASE environment variable names, never raw secret values.`
        );
      }
      sanitizedRefs.push({
        key: ref.key,
        refName: ref.refName,
        required: Boolean(ref.required),
      });
    }
    const updated: EnvironmentConfig = {
      environment: envKey,
      targetName: config.targetName.trim() || envs[envKey].targetName,
      providerId: config.providerId,
      region: config.region?.trim() || undefined,
      customDomain: config.customDomain?.trim() || undefined,
      healthCheckPath: config.healthCheckPath?.trim() || "/",
      publicEnv: { ...(config.publicEnv ?? {}) },
      secretRefs: sanitizedRefs,
      updatedAt: new Date().toISOString(),
    };
    envs[envKey] = updated;
    return {
      ...updated,
      secretRefs: this.enrichSecretRefs(updated.secretRefs),
    };
  }

  public getHistory(projectId: string): DeploymentRecord[] {
    return this.historyByProject.get(projectId) ?? [];
  }

  private nextVersion(projectId: string): { version: string; versionNumber: number } {
    const next = (this.versionCounterByProject.get(projectId) ?? 0) + 1;
    this.versionCounterByProject.set(projectId, next);
    return { version: `v${next}`, versionNumber: next };
  }

  private saveRecord(record: DeploymentRecord, files?: RuntimeFileInput[]): void {
    this.recordsById.set(record.deploymentId, record);
    if (files) {
      this.filesByDeploymentId.set(
        record.deploymentId,
        files.map((f) => ({ path: f.path, content: f.content }))
      );
    }
    const list = this.historyByProject.get(record.projectId) ?? [];
    const idx = list.findIndex((r) => r.deploymentId === record.deploymentId);
    if (idx >= 0) {
      list[idx] = record;
    } else {
      list.unshift(record);
      if (list.length > MAX_HISTORY) {
        const evicted = list.splice(MAX_HISTORY);
        this.historyByProject.set(record.projectId, list);
        this.forgetEvictedRecords(evicted);
        return;
      }
    }
    this.historyByProject.set(record.projectId, list);
  }

  private forgetEvictedRecords(evicted: readonly DeploymentRecord[]): void {
    for (const old of evicted) {
      const stillInHistory = Array.from(this.historyByProject.values()).some(
        (records) => records.some((r) => r.deploymentId === old.deploymentId)
      );
      if (!stillInHistory) {
        this.recordsById.delete(old.deploymentId);
        this.filesByDeploymentId.delete(old.deploymentId);
      }
    }
  }

  private resolveSecretRefsToPrivateEnv(
    secretRefs?: readonly EnvironmentSecretRef[],
    explicitPrivateEnv?: Record<string, string>
  ): Record<string, string> {
    const resolved: Record<string, string> = { ...(explicitPrivateEnv ?? {}) };
    if (secretRefs) {
      for (const ref of secretRefs) {
        const val = ((val) => (val && !isPlaceholderSecret(val) ? val : null))(this.env[ref.refName]?.trim());
        if (val && !(ref.key in resolved)) {
          resolved[ref.key] = val;
        }
      }
    }
    return resolved;
  }

  public async execute(
    request: ExecuteDeploymentRequest,
    lineage?: {
      promotedFromDeploymentId?: string;
      rolledBackFromDeploymentId?: string;
    }
  ): Promise<DeploymentRecord> {
    const provider = this.providers.get(request.providerId);
    if (!provider) {
      throw new Error(`Unknown deployment provider "${request.providerId}".`);
    }

    const now = new Date().toISOString();
    const deploymentId = `dep-${Date.now()}-${randomUUID().slice(0, 8)}`;
    const normalizedEnv = normalizeDeploymentEnvironment(request.config.environment);
    const { version, versionNumber } = this.nextVersion(request.projectId);
    const manifest: DeploymentManifest = {
      version,
      versionNumber,
      projectId: request.projectId,
      environment: normalizedEnv,
      providerId: provider.id,
      filesHash: computeFilesHash(request.files),
      fileCount: request.files.length,
      publicEnvKeys: Object.keys(request.config.publicEnv ?? {}).sort(),
      secretRefNames: (request.config.secretRefs ?? []).map((r) => r.refName).sort(),
      createdAt: now,
      promotedFromDeploymentId: lineage?.promotedFromDeploymentId,
      rolledBackFromDeploymentId: lineage?.rolledBackFromDeploymentId,
    };

    const resolvedPrivateEnv = this.resolveSecretRefsToPrivateEnv(
      request.config.secretRefs,
      request.privateEnv
    );
    const effectiveRequest: ExecuteDeploymentRequest = {
      ...request,
      privateEnv: resolvedPrivateEnv,
    };

    const compat = detectProjectRuntime(request.files);
    const extraSecrets = Object.values(resolvedPrivateEnv).filter(
      (v) => v.length >= 6
    );
    const ctx: ServerDeploymentContext = {
      env: this.env,
      fetchImpl: this.fetchImpl,
      runtimeKind: compat.adapterId,
      extraSecrets,
    };

    const logs: DeploymentLogEntry[] = [];
    const appendLog = (level: DeploymentLogEntry["level"], message: string) => {
      logs.push({
        timestamp: new Date().toISOString(),
        level,
        message: redactSecrets(message, this.env, extraSecrets),
      });
    };

    const validation = this.validateConfig(provider.id, request.config);
    if (!validation.valid) {
      const errMsg = validation.issues.join(" ");
      const failedRecord: DeploymentRecord = {
        deploymentId,
        providerId: provider.id,
        providerName: provider.name,
        projectId: request.projectId,
        projectName: request.projectName,
        targetName: request.config.targetName,
        environment: request.config.environment ?? "production",
        state: "failed",
        executedRemotely: false,
        deploymentUrl: null,
        providerDeploymentId: null,
        createdAt: now,
        updatedAt: now,
        summary: `Configuration validation failed: ${errMsg}`,
        generatedFiles: [],
        instructions: [],
        logs: [
          {
            timestamp: now,
            level: "error",
            message: redactSecrets(errMsg, this.env, extraSecrets),
          },
        ],
        errorMessage: errMsg,
        version,
        versionNumber,
        manifest,
        healthCheck: null,
        promotedFromDeploymentId: lineage?.promotedFromDeploymentId ?? null,
        rolledBackFromDeploymentId: lineage?.rolledBackFromDeploymentId ?? null,
        recoveryGuidance: buildRecoveryGuidance(errMsg, provider.name),
      };
      this.saveRecord(failedRecord, request.files);
      return failedRecord;
    }

    const prepared = provider.prepareArtifacts(effectiveRequest, ctx);
    appendLog("info", `Manifest ${version} (${manifest.filesHash}, ${manifest.fileCount} files) prepared for ${normalizedEnv}.`);
    appendLog("info", prepared.summary);

    if (request.mode === "prepare" || !provider.executeRemoteDeploy) {
      const prepRecord: DeploymentRecord = {
        deploymentId,
        providerId: provider.id,
        providerName: provider.name,
        projectId: request.projectId,
        projectName: request.projectName,
        targetName: request.config.targetName,
        environment: request.config.environment ?? "production",
        state: "prepared-only",
        executedRemotely: false,
        deploymentUrl: null,
        providerDeploymentId: null,
        createdAt: now,
        updatedAt: new Date().toISOString(),
        summary: prepared.summary,
        generatedFiles: prepared.artifacts,
        instructions: prepared.instructions,
        logs,
        errorMessage: null,
        version,
        versionNumber,
        manifest,
        healthCheck: null,
        promotedFromDeploymentId: lineage?.promotedFromDeploymentId ?? null,
        rolledBackFromDeploymentId: lineage?.rolledBackFromDeploymentId ?? null,
      };
      this.saveRecord(prepRecord, request.files);
      return prepRecord;
    }

    if (!request.confirmed) {
      const errMsg = "Explicit confirmation (confirmed: true) required for live remote deployment.";
      const deniedRecord: DeploymentRecord = {
        deploymentId,
        providerId: provider.id,
        providerName: provider.name,
        projectId: request.projectId,
        projectName: request.projectName,
        targetName: request.config.targetName,
        environment: request.config.environment ?? "production",
        state: "failed",
        executedRemotely: false,
        deploymentUrl: null,
        providerDeploymentId: null,
        createdAt: now,
        updatedAt: new Date().toISOString(),
        summary: "Remote deployment blocked: explicit user confirmation is required.",
        generatedFiles: prepared.artifacts,
        instructions: prepared.instructions,
        logs,
        errorMessage: errMsg,
        version,
        versionNumber,
        manifest,
        healthCheck: null,
        promotedFromDeploymentId: lineage?.promotedFromDeploymentId ?? null,
        rolledBackFromDeploymentId: lineage?.rolledBackFromDeploymentId ?? null,
        recoveryGuidance: buildRecoveryGuidance(errMsg, provider.name),
      };
      this.saveRecord(deniedRecord, request.files);
      return deniedRecord;
    }

    try {
      const result = await provider.executeRemoteDeploy(
        effectiveRequest,
        ctx,
        appendLog,
        prepared
      );
      const errText = result.errorMessage
        ? redactSecrets(result.errorMessage, this.env, extraSecrets)
        : null;
      const record: DeploymentRecord = {
        deploymentId,
        providerId: provider.id,
        providerName: provider.name,
        projectId: request.projectId,
        projectName: request.projectName,
        targetName: request.config.targetName,
        environment: request.config.environment ?? "production",
        state: result.state,
        executedRemotely: true,
        deploymentUrl: result.deploymentUrl,
        providerDeploymentId: result.providerDeploymentId,
        createdAt: now,
        updatedAt: new Date().toISOString(),
        summary: redactSecrets(result.summary, this.env, extraSecrets),
        generatedFiles: prepared.artifacts,
        instructions: prepared.instructions,
        logs,
        errorMessage: errText,
        version,
        versionNumber,
        manifest,
        healthCheck: null,
        promotedFromDeploymentId: lineage?.promotedFromDeploymentId ?? null,
        rolledBackFromDeploymentId: lineage?.rolledBackFromDeploymentId ?? null,
        recoveryGuidance:
          result.state === "failed"
            ? buildRecoveryGuidance(errText ?? result.summary, provider.name)
            : undefined,
      };
      this.saveRecord(record, request.files);
      return record;
    } catch (err) {
      const msg = redactSecrets(
        err instanceof Error ? err.message : String(err),
        this.env,
        extraSecrets
      );
      appendLog("error", msg);
      const errRecord: DeploymentRecord = {
        deploymentId,
        providerId: provider.id,
        providerName: provider.name,
        projectId: request.projectId,
        projectName: request.projectName,
        targetName: request.config.targetName,
        environment: request.config.environment ?? "production",
        state: "failed",
        executedRemotely: true,
        deploymentUrl: null,
        providerDeploymentId: null,
        createdAt: now,
        updatedAt: new Date().toISOString(),
        summary: `Deployment failed: ${msg}`,
        generatedFiles: prepared.artifacts,
        instructions: prepared.instructions,
        logs,
        errorMessage: msg,
        version,
        versionNumber,
        manifest,
        healthCheck: null,
        promotedFromDeploymentId: lineage?.promotedFromDeploymentId ?? null,
        rolledBackFromDeploymentId: lineage?.rolledBackFromDeploymentId ?? null,
        recoveryGuidance: buildRecoveryGuidance(msg, provider.name),
      };
      this.saveRecord(errRecord, request.files);
      return errRecord;
    }
  }

  public async checkHealth(
    deploymentId: string,
    healthCheckPath?: string
  ): Promise<DeploymentHealthCheckResult> {
    const record = this.recordsById.get(deploymentId);
    if (!record) {
      throw new Error(`Deployment "${deploymentId}" not found.`);
    }
    const checkedAt = new Date().toISOString();
    if (!record.deploymentUrl) {
      const na: DeploymentHealthCheckResult = {
        deploymentId,
        url: null,
        checkedAt,
        status: "not-applicable",
        httpStatus: null,
        latencyMs: null,
        message: "Deployment has no live URL to probe (prepare-only or failed).",
      };
      this.saveRecord({ ...record, healthCheck: na, updatedAt: checkedAt });
      return na;
    }

    const baseUrl = record.deploymentUrl.replace(/\/+$/, "");
    const suffix = healthCheckPath
      ? healthCheckPath.startsWith("/")
        ? healthCheckPath
        : `/${healthCheckPath}`
      : "/";
    const probeUrl = `${baseUrl}${suffix}`;

    try {
      await assertSafeExternalUrl(probeUrl, "deployment-health");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Health check URL blocked by SSRF guard.";
      const blocked: DeploymentHealthCheckResult = {
        deploymentId,
        url: probeUrl,
        checkedAt,
        status: "unreachable",
        httpStatus: null,
        latencyMs: null,
        message: msg,
      };
      this.saveRecord({ ...record, healthCheck: blocked, updatedAt: checkedAt });
      return blocked;
    }

    const start = Date.now();
    try {
      const res = await this.fetchImpl(probeUrl, { method: "GET" });
      const latencyMs = Date.now() - start;
      const healthy = res.status >= 200 && res.status < 400;
      const result: DeploymentHealthCheckResult = {
        deploymentId,
        url: probeUrl,
        checkedAt,
        status: healthy ? "healthy" : "unhealthy",
        httpStatus: res.status,
        latencyMs,
        message: healthy
          ? `HTTP ${res.status} OK (${latencyMs}ms)`
          : `Health probe returned HTTP ${res.status} (${latencyMs}ms)`,
      };
      this.saveRecord({ ...record, healthCheck: result, updatedAt: checkedAt });
      return result;
    } catch (err) {
      const latencyMs = Date.now() - start;
      const msg = redactSecrets(
        err instanceof Error ? err.message : String(err),
        this.env
      );
      const unreachable: DeploymentHealthCheckResult = {
        deploymentId,
        url: probeUrl,
        checkedAt,
        status: "unreachable",
        httpStatus: null,
        latencyMs,
        message: `Health probe unreachable: ${msg}`,
      };
      this.saveRecord({ ...record, healthCheck: unreachable, updatedAt: checkedAt });
      return unreachable;
    }
  }

  public async promote(
    request: PromoteDeploymentRequest
  ): Promise<DeploymentRecord> {
    const source = this.recordsById.get(request.sourceDeploymentId);
    if (!source || source.projectId !== request.projectId) {
      throw new Error(`Source deployment "${request.sourceDeploymentId}" not found for project "${request.projectId}".`);
    }
    const sourceEnv = normalizeDeploymentEnvironment(source.environment);
    if (request.targetEnvironment === "production" && sourceEnv === "production") {
      throw new Error("Source deployment is already in production.");
    }
    if (source.state !== "succeeded" && source.state !== "prepared-only") {
      throw new Error(
        `Cannot promote deployment "${source.deploymentId}" in state "${source.state}". Only verified succeeded (or prepared-only for config connectors) deployments can be promoted.`
      );
    }
    const files = this.filesByDeploymentId.get(source.deploymentId);
    if (!files) {
      throw new Error("Deployment file snapshot is no longer available for promotion.");
    }

    const envs = this.ensureProjectEnvironments(request.projectId);
    const targetEnvCfg = envs[request.targetEnvironment];
    const provider = this.providers.get(source.providerId);
    const mode = provider?.executeRemoteDeploy && source.executedRemotely ? "deploy" : "prepare";

    return this.execute(
      {
        providerId: source.providerId,
        projectId: source.projectId,
        projectName: source.projectName,
        files,
        mode,
        confirmed: request.confirmed,
        config: {
          connectorId: source.providerId,
          targetName: request.targetName?.trim() || targetEnvCfg.targetName || source.targetName,
          environment: request.targetEnvironment,
          region: targetEnvCfg.region,
          customDomain: request.customDomain?.trim() || targetEnvCfg.customDomain,
          publicEnv: targetEnvCfg.publicEnv,
          secretRefs: targetEnvCfg.secretRefs,
          healthCheckPath: targetEnvCfg.healthCheckPath,
        },
      },
      { promotedFromDeploymentId: source.deploymentId }
    );
  }

  public async rollback(
    request: RollbackDeploymentRequest
  ): Promise<DeploymentRecord> {
    const target = this.recordsById.get(request.targetDeploymentId);
    if (!target || target.projectId !== request.projectId) {
      throw new Error(`Target deployment "${request.targetDeploymentId}" not found for project "${request.projectId}".`);
    }
    if (target.state !== "succeeded" && target.state !== "prepared-only") {
      throw new Error(
        `Cannot roll back to deployment "${target.deploymentId}" because its state is "${target.state}".`
      );
    }
    const files = this.filesByDeploymentId.get(target.deploymentId);
    if (!files) {
      throw new Error("Versioned file snapshot is unavailable for rollback.");
    }

    const targetEnv = normalizeDeploymentEnvironment(target.environment);
    const envs = this.ensureProjectEnvironments(request.projectId);
    const envCfg = envs[targetEnv];
    const provider = this.providers.get(target.providerId);
    const mode = provider?.executeRemoteDeploy && target.executedRemotely ? "deploy" : "prepare";

    return this.execute(
      {
        providerId: target.providerId,
        projectId: target.projectId,
        projectName: target.projectName,
        files,
        mode,
        confirmed: request.confirmed,
        config: {
          connectorId: target.providerId,
          targetName: target.targetName,
          environment: targetEnv,
          region: envCfg.region,
          customDomain: envCfg.customDomain,
          publicEnv: envCfg.publicEnv,
          secretRefs: envCfg.secretRefs,
          healthCheckPath: envCfg.healthCheckPath,
        },
      },
      { rolledBackFromDeploymentId: target.deploymentId }
    );
  }

  public async refreshStatus(deploymentId: string): Promise<DeploymentRecord> {
    const record = this.recordsById.get(deploymentId);
    if (!record) {
      throw new Error(`Deployment "${deploymentId}" not found.`);
    }
    const provider = this.providers.get(record.providerId);
    if (!provider?.pollStatus) {
      return record;
    }
    const ctx: ServerDeploymentContext = {
      env: this.env,
      fetchImpl: this.fetchImpl,
      runtimeKind: null,
      extraSecrets: [],
    };
    const polled = await provider.pollStatus(record, ctx);
    const updated: DeploymentRecord = {
      ...record,
      state: polled.state,
      deploymentUrl: polled.deploymentUrl,
      summary: redactSecrets(polled.summary, this.env),
      updatedAt: new Date().toISOString(),
    };
    this.saveRecord(updated);
    return updated;
  }

  public async cancel(deploymentId: string): Promise<DeploymentRecord> {
    const record = this.recordsById.get(deploymentId);
    if (!record) {
      throw new Error(`Deployment "${deploymentId}" not found.`);
    }
    const provider = this.providers.get(record.providerId);
    if (!provider?.cancelDeployment) {
      throw new Error(
        `Provider "${record.providerName}" does not support remote deployment cancellation.`
      );
    }
    const ctx: ServerDeploymentContext = {
      env: this.env,
      fetchImpl: this.fetchImpl,
      runtimeKind: null,
      extraSecrets: [],
    };
    const res = await provider.cancelDeployment(record, ctx);
    const updated: DeploymentRecord = {
      ...record,
      state: res.cancelled ? "cancelled" : record.state,
      summary: redactSecrets(res.summary, this.env),
      updatedAt: new Date().toISOString(),
    };
    this.saveRecord(updated);
    return updated;
  }
}
