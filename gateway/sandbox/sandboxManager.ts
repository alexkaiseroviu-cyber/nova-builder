import type { RuntimeFileInput } from "../../src/core/runtime/contracts.js";
import {
  clampSandboxResourceLimits,
  createLocalProcessSecurityPosture,
  type SandboxBackendKind,
  type SandboxCapabilities,
  type SandboxCleanupReport,
  type SandboxHealthReport,
  type SandboxInstanceSnapshot,
  type SandboxStartRequest,
} from "../../src/core/sandbox/contracts.js";
import type { RuntimeManager } from "../runtime/runtimeManager.js";
import {
  DockerSandboxRuntime,
  type DockerSandboxRuntimeOptions,
} from "./dockerSandboxRuntime.js";
import { validateSandboxProjectId } from "./sandboxValidation.js";

export interface SandboxManagerOptions extends DockerSandboxRuntimeOptions {
  runtimeManager?: RuntimeManager;
}

export class SandboxManager {
  private readonly dockerRuntime: DockerSandboxRuntime;
  private readonly runtimeManager?: RuntimeManager;

  constructor(options?: SandboxManagerOptions) {
    this.dockerRuntime = new DockerSandboxRuntime(options);
    this.runtimeManager = options?.runtimeManager;
  }

  public getDockerRuntime(): DockerSandboxRuntime {
    return this.dockerRuntime;
  }

  public async getCapabilities(): Promise<SandboxCapabilities> {
    return this.dockerRuntime.getCapabilitiesSummary(0);
  }

  public listInstances(): SandboxInstanceSnapshot[] {
    return this.dockerRuntime.listInstances();
  }

  public getStatus(projectId: string): SandboxInstanceSnapshot | null {
    const validId = validateSandboxProjectId(projectId);
    const dockerInst = this.dockerRuntime.inspect(validId);
    if (dockerInst) return dockerInst;

    if (this.runtimeManager) {
      const localPayload = this.runtimeManager.getStatus(validId);
      if (localPayload.status.state !== "idle") {
        const now = new Date().toISOString();
        const isRunning = localPayload.status.state === "running";
        return {
          sandboxId: `local-${validId}`,
          projectId: validId,
          backend: "local-process",
          state: isRunning
            ? "healthy"
            : localPayload.status.state === "failed"
              ? "failed"
              : localPayload.status.state === "stopped"
                ? "stopped"
                : "starting",
          containerId: null,
          containerName: null,
          postgresContainerId: null,
          networkName: null,
          previewUrl: localPayload.status.previewUrl,
          backendUrl: localPayload.status.backend?.url ?? null,
          image: null,
          resourceLimits: clampSandboxResourceLimits(),
          securityPosture: createLocalProcessSecurityPosture(),
          health: {
            sandboxId: `local-${validId}`,
            projectId: validId,
            backend: "local-process",
            healthy: isRunning,
            status: isRunning ? "healthy" : "stopped",
            checkedAt: now,
            details: isRunning
              ? "Local child-process runtime is active (NOT container-isolated)."
              : `Local runtime state: ${localPayload.status.state}.`,
          },
          createdAt: localPayload.status.startedAt ?? now,
          updatedAt: now,
          expiresAt: null,
          lastError: localPayload.status.error?.message ?? null,
          logs: localPayload.logs.slice(-40).map((l) => ({
            timestamp: l.timestamp,
            stream: l.stream === "stderr" ? "stderr" : "stdout",
            message: l.message,
          })),
        };
      }
    }
    return null;
  }

  public async start(
    request: SandboxStartRequest,
    files: RuntimeFileInput[],
    signal?: AbortSignal
  ): Promise<SandboxInstanceSnapshot> {
    const validId = validateSandboxProjectId(request.projectId);
    const backend: SandboxBackendKind = request.backend ?? "local-process";

    if (backend === "docker-oci") {
      return this.dockerRuntime.createAndStart(
        { ...request, projectId: validId },
        files,
        signal
      );
    }

    // Local-process backend delegates honestly to existing RuntimeManager
    if (!this.runtimeManager) {
      throw new Error("Local RuntimeManager is not attached to SandboxManager.");
    }
    await this.runtimeManager.start(
      validId,
      files,
      request.mode ? { mode: request.mode } : undefined,
      signal
    );
    const status = this.getStatus(validId);
    if (!status) {
      throw new Error("Failed to read local runtime status after start.");
    }
    return status;
  }

  public async stop(projectId: string): Promise<SandboxInstanceSnapshot | null> {
    const validId = validateSandboxProjectId(projectId);
    const dockerInst = this.dockerRuntime.inspect(validId);
    if (dockerInst) {
      return this.dockerRuntime.stop(validId);
    }
    if (this.runtimeManager) {
      await this.runtimeManager.stop(validId);
      return this.getStatus(validId);
    }
    return null;
  }

  public async syncFiles(
    projectId: string,
    files: RuntimeFileInput[],
    deletedPaths?: string[]
  ): Promise<{ synced: number; removed: number }> {
    const validId = validateSandboxProjectId(projectId);
    if (this.dockerRuntime.inspect(validId)) {
      return this.dockerRuntime.syncFiles(validId, files, deletedPaths);
    }
    if (this.runtimeManager) {
      await this.runtimeManager.syncFiles(validId, files, deletedPaths);
      return { synced: files.length, removed: deletedPaths?.length ?? 0 };
    }
    throw new Error(`No active sandbox for project "${validId}".`);
  }

  public async healthCheck(projectId: string): Promise<SandboxHealthReport> {
    const validId = validateSandboxProjectId(projectId);
    if (this.dockerRuntime.inspect(validId)) {
      return this.dockerRuntime.healthCheck(validId);
    }
    const status = this.getStatus(validId);
    const now = new Date().toISOString();
    if (status?.health) return status.health;
    return {
      sandboxId: "none",
      projectId: validId,
      backend: "local-process",
      healthy: false,
      status: "stopped",
      checkedAt: now,
      details: "No active sandbox or local runtime for this project.",
    };
  }

  public cleanupStale(): Promise<SandboxCleanupReport> {
    return this.dockerRuntime.cleanupStale();
  }

  public async shutdownAll(): Promise<void> {
    await this.dockerRuntime.shutdownAll();
  }
}
