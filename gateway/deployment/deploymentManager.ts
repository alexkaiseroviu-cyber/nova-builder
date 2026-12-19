import { randomUUID } from "node:crypto";
import type {
  DeploymentLogEntry,
  DeploymentProviderSummary,
  DeploymentRecord,
  DeploymentTargetConfig,
  DeploymentValidationResult,
  ExecuteDeploymentRequest,
} from "../../src/core/deployment/contracts.js";
import { detectProjectRuntime } from "../../src/core/runtime/compatibility.js";
import { redactSecrets } from "../env.js";
import { fetchWithTimeout } from "../fetchWithTimeout.js";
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

export class DeploymentManager {
  private readonly providers = new Map<string, ServerDeploymentProvider>();
  private readonly historyByProject = new Map<string, DeploymentRecord[]>();
  private readonly recordsById = new Map<string, DeploymentRecord>();
  private readonly env: Record<string, string | undefined>;
  private readonly fetchImpl: DeploymentFetchFn;

  constructor(options?: {
    env?: Record<string, string | undefined>;
    fetchImpl?: DeploymentFetchFn;
  }) {
    this.env = options?.env ?? process.env;
    this.fetchImpl =
      options?.fetchImpl ??
      ((url, init) => fetchWithTimeout(url, init ?? {}, { providerId: "deployment", timeoutMs: 25_000 }));

    this.register(new DockerComposeDeploymentProvider());
    this.register(new VercelDeploymentProvider());
    this.register(new RenderDeploymentProvider());
    this.register(new CloudflareDeploymentProvider());
  }

  public register(provider: ServerDeploymentProvider): void {
    this.providers.set(provider.id, provider);
  }

  public listProviders(): DeploymentProviderSummary[] {
    return Array.from(this.providers.values()).map((p) =>
      p.getSummary(this.env)
    );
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
    return provider.validateConfig(config, this.env);
  }

  public getHistory(projectId: string): DeploymentRecord[] {
    return this.historyByProject.get(projectId) ?? [];
  }

  private saveRecord(record: DeploymentRecord): void {
    this.recordsById.set(record.deploymentId, record);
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

  /**
   * Drops pruned deployment records from the id lookup so memory stays bounded
   * by the per-project history cap. A record still present in any project's
   * history is kept.
   */
  private forgetEvictedRecords(evicted: readonly DeploymentRecord[]): void {
    for (const old of evicted) {
      const stillInHistory = Array.from(this.historyByProject.values()).some(
        (records) => records.some((r) => r.deploymentId === old.deploymentId)
      );
      if (!stillInHistory) this.recordsById.delete(old.deploymentId);
    }
  }

  public async execute(
    request: ExecuteDeploymentRequest
  ): Promise<DeploymentRecord> {
    const provider = this.providers.get(request.providerId);
    if (!provider) {
      throw new Error(`Unknown deployment provider "${request.providerId}".`);
    }

    const now = new Date().toISOString();
    const deploymentId = `dep-${Date.now()}-${randomUUID().slice(0, 8)}`;
    const compat = detectProjectRuntime(request.files);
    const extraSecrets = Object.values(request.privateEnv ?? {}).filter(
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

    const validation = provider.validateConfig(request.config, this.env);
    if (!validation.valid) {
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
        summary: `Configuration validation failed: ${validation.issues.join(" ")}`,
        generatedFiles: [],
        instructions: [],
        logs: [
          {
            timestamp: now,
            level: "error",
            message: redactSecrets(validation.issues.join(" "), this.env, extraSecrets),
          },
        ],
        errorMessage: validation.issues.join(" "),
      };
      this.saveRecord(failedRecord);
      return failedRecord;
    }

    const prepared = provider.prepareArtifacts(request, ctx);
    appendLog("info", prepared.summary);

    // Prepare-only mode OR provider does not support direct remote execution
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
      };
      this.saveRecord(prepRecord);
      return prepRecord;
    }

    // Remote deployment requires explicit user confirmation
    if (!request.confirmed) {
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
        errorMessage: "Explicit confirmation (confirmed: true) required for live remote deployment.",
      };
      this.saveRecord(deniedRecord);
      return deniedRecord;
    }

    try {
      const result = await provider.executeRemoteDeploy(request, ctx, appendLog, prepared);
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
        errorMessage: result.errorMessage
          ? redactSecrets(result.errorMessage, this.env, extraSecrets)
          : null,
      };
      this.saveRecord(record);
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
      };
      this.saveRecord(errRecord);
      return errRecord;
    }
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
