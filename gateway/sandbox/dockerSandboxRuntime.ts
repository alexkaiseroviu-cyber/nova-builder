import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RuntimeFileInput } from "../../src/core/runtime/contracts.js";
import {
  assertSandboxStateTransition,
  clampSandboxResourceLimits,
  createDockerSecurityPosture,
  type SandboxBackendKind,
  type SandboxCapabilities,
  type SandboxCleanupReport,
  type SandboxHealthReport,
  type SandboxInstanceSnapshot,
  type SandboxLogEntry,
  type SandboxNetworkPolicy,
  type SandboxResourceLimits,
  type SandboxStartRequest,
  type SandboxState,
} from "../../src/core/sandbox/contracts.js";
import { WorkspaceMaterializer } from "../runtime/workspaceMaterializer.js";
import {
  ChildProcessDockerRunner,
  type DockerCommandRunner,
} from "./dockerCommandRunner.js";
import {
  sanitizeContainerEnv,
  validateContainerImage,
  validateSandboxMountPath,
  validateSandboxProjectId,
} from "./sandboxValidation.js";

export interface SandboxRuntime {
  readonly kind: SandboxBackendKind;
  detectCapabilities(): Promise<{
    available: boolean;
    daemonReachable: boolean;
    version: string | null;
    reason: string;
  }>;
  createAndStart(
    request: SandboxStartRequest,
    files: RuntimeFileInput[],
    signal?: AbortSignal
  ): Promise<SandboxInstanceSnapshot>;
  inspect(projectId: string): SandboxInstanceSnapshot | null;
  healthCheck(projectId: string): Promise<SandboxHealthReport>;
  syncFiles(
    projectId: string,
    files: RuntimeFileInput[],
    deletedPaths?: string[]
  ): Promise<{ synced: number; removed: number }>;
  stop(projectId: string): Promise<SandboxInstanceSnapshot | null>;
  cleanupStale(): Promise<SandboxCleanupReport>;
  listInstances(): SandboxInstanceSnapshot[];
  shutdownAll(): Promise<void>;
}

export interface DockerSandboxRuntimeOptions {
  runner?: DockerCommandRunner;
  workspaceBaseDir?: string;
  defaultImage?: string;
  postgresImage?: string;
  maxConcurrentSandboxes?: number;
}

interface ManagedContainerRecord {
  snapshot: SandboxInstanceSnapshot;
  workspaceDir: string;
  expirationTimer: ReturnType<typeof setTimeout> | null;
}

const DEFAULT_NODE_IMAGE = "node:22-alpine";
const DEFAULT_POSTGRES_IMAGE = "postgres:16-alpine";
const MANAGED_LABEL = "nova-builder.managed=true";
const MAX_LOGS = 200;

export class DockerSandboxRuntime implements SandboxRuntime {
  public readonly kind: SandboxBackendKind = "docker-oci";
  private readonly runner: DockerCommandRunner;
  private readonly workspaceBaseDir: string;
  private readonly defaultImage: string;
  private readonly postgresImage: string;
  private readonly maxConcurrentSandboxes: number;
  private readonly materializer: WorkspaceMaterializer;
  private readonly instances = new Map<string, ManagedContainerRecord>();

  constructor(options?: DockerSandboxRuntimeOptions) {
    this.runner = options?.runner ?? new ChildProcessDockerRunner("docker");
    this.workspaceBaseDir =
      options?.workspaceBaseDir ??
      path.join(tmpdir(), "nova-builder-sandboxes");
    this.defaultImage = validateContainerImage(
      options?.defaultImage ?? DEFAULT_NODE_IMAGE
    );
    this.postgresImage = validateContainerImage(
      options?.postgresImage ?? DEFAULT_POSTGRES_IMAGE
    );
    this.maxConcurrentSandboxes = Math.max(
      1,
      Math.min(8, options?.maxConcurrentSandboxes ?? 2)
    );
    this.materializer = new WorkspaceMaterializer(this.workspaceBaseDir);
  }

  public async detectCapabilities(): Promise<{
    available: boolean;
    daemonReachable: boolean;
    version: string | null;
    reason: string;
  }> {
    const versionRes = await this.runner.exec(
      ["info", "--format", "{{.ServerVersion}}"],
      { timeoutMs: 5_000 }
    );
    if (versionRes.notFound) {
      return {
        available: false,
        daemonReachable: false,
        version: null,
        reason:
          "Docker CLI is not installed on this host. Container sandbox mode is unavailable; local child-process runtime remains available.",
      };
    }
    if (versionRes.exitCode !== 0 || versionRes.timedOut) {
      const detail = (versionRes.stderr || versionRes.stdout || "").trim();
      return {
        available: true,
        daemonReachable: false,
        version: null,
        reason: detail
          ? `Docker CLI found but daemon is unreachable: ${detail.slice(0, 180)}`
          : "Docker CLI found but the Docker daemon is not running or accessible.",
      };
    }
    const ver = versionRes.stdout.trim() || "unknown";
    return {
      available: true,
      daemonReachable: true,
      version: ver,
      reason: `Docker daemon reachable (server ${ver}).`,
    };
  }

  public buildDockerRunArgs(params: {
    containerName: string;
    projectId: string;
    sandboxId: string;
    workspaceDir: string;
    image: string;
    networkName: string | null;
    networkPolicy: SandboxNetworkPolicy;
    limits: SandboxResourceLimits;
    env: Record<string, string>;
    command: string[];
  }): string[] {
    const validatedMount = validateSandboxMountPath(
      params.workspaceDir,
      this.workspaceBaseDir
    );
    const validatedImage = validateContainerImage(params.image);
    const safeEnv = sanitizeContainerEnv(params.env);

    const args: string[] = [
      "run",
      "-d",
      "--rm",
      "--name",
      params.containerName,
      "--label",
      MANAGED_LABEL,
      "--label",
      `nova-builder.project=${params.projectId}`,
      "--label",
      `nova-builder.sandbox=${params.sandboxId}`,
      "--user",
      "1000:1000",
      "--read-only",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges:true",
      "--pids-limit",
      String(params.limits.pidsLimit),
      "--cpus",
      params.limits.cpuLimit,
      "--memory",
      `${params.limits.memoryMb}m`,
      "--memory-swap",
      `${params.limits.memoryMb}m`,
      "--tmpfs",
      `/tmp:rw,noexec,nosuid,size=${params.limits.diskMb}m`,
      "--workdir",
      "/workspace",
      "-v",
      `${validatedMount}:/workspace:rw`,
    ];

    if (params.networkPolicy === "none") {
      args.push("--network", "none");
    } else if (params.networkName) {
      args.push("--network", params.networkName);
    } else {
      args.push("--network", "none");
    }

    for (const [k, v] of Object.entries(safeEnv)) {
      args.push("-e", `${k}=${v}`);
    }

    args.push(validatedImage, ...params.command);
    return args;
  }

  private transition(
    snapshot: SandboxInstanceSnapshot,
    next: SandboxState,
    logMessage?: string,
    stream: SandboxLogEntry["stream"] = "system"
  ): void {
    assertSandboxStateTransition(snapshot.state, next);
    snapshot.state = next;
    snapshot.updatedAt = new Date().toISOString();
    if (logMessage) {
      snapshot.logs = [
        ...snapshot.logs.slice(-(MAX_LOGS - 1)),
        { timestamp: snapshot.updatedAt, stream, message: logMessage },
      ];
    }
  }

  public async createAndStart(
    request: SandboxStartRequest,
    files: RuntimeFileInput[],
    signal?: AbortSignal
  ): Promise<SandboxInstanceSnapshot> {
    const projectId = validateSandboxProjectId(request.projectId);
    const limits = clampSandboxResourceLimits(request.resourceLimits);
    const networkPolicy: SandboxNetworkPolicy =
      request.networkPolicy ?? (request.enablePostgres ? "bridge-restricted" : "none");
    const image = request.image
      ? validateContainerImage(request.image)
      : this.defaultImage;

    const cap = await this.detectCapabilities();
    const now = new Date().toISOString();
    const sandboxId = `sbx-${randomUUID().slice(0, 12)}`;

    if (!cap.daemonReachable) {
      return {
        sandboxId,
        projectId,
        backend: "docker-oci",
        state: "unavailable",
        containerId: null,
        containerName: null,
        postgresContainerId: null,
        networkName: null,
        previewUrl: null,
        backendUrl: null,
        image,
        resourceLimits: limits,
        securityPosture: createDockerSecurityPosture(networkPolicy),
        health: {
          sandboxId,
          projectId,
          backend: "docker-oci",
          healthy: false,
          status: "unavailable",
          checkedAt: now,
          details: cap.reason,
        },
        createdAt: now,
        updatedAt: now,
        expiresAt: null,
        lastError: cap.reason,
        logs: [{ timestamp: now, stream: "stderr", message: cap.reason }],
      };
    }

    // Stop any prior sandbox for the same project
    if (this.instances.has(projectId)) {
      await this.stop(projectId);
    }

    // Enforce concurrent sandbox limit
    const activeCount = Array.from(this.instances.values()).filter((rec) =>
      ["creating", "starting", "running", "healthy", "unhealthy"].includes(
        rec.snapshot.state
      )
    ).length;
    if (activeCount >= this.maxConcurrentSandboxes) {
      throw new Error(
        `Concurrent sandbox limit reached (${this.maxConcurrentSandboxes}). Stop an active sandbox before starting another.`
      );
    }

    const containerName = `nova-sbx-${projectId.toLowerCase().slice(0, 24)}-${sandboxId.slice(-6)}`;
    const snapshot: SandboxInstanceSnapshot = {
      sandboxId,
      projectId,
      backend: "docker-oci",
      state: "idle",
      containerId: null,
      containerName,
      postgresContainerId: null,
      networkName: null,
      previewUrl: null,
      backendUrl: null,
      image,
      resourceLimits: limits,
      securityPosture: createDockerSecurityPosture(networkPolicy),
      health: null,
      createdAt: now,
      updatedAt: now,
      expiresAt: new Date(Date.now() + limits.maxDurationMs).toISOString(),
      lastError: null,
      logs: [],
    };

    this.transition(snapshot, "creating", `Materializing workspace for sandbox ${sandboxId}.`);

    mkdirSync(this.workspaceBaseDir, { recursive: true });
    const workspaceDir = this.materializer.materializeProject(projectId, files);
    validateSandboxMountPath(workspaceDir, this.workspaceBaseDir);

    let networkName: string | null = null;
    let pgContainerId: string | null = null;

    try {
      if (request.enablePostgres) {
        networkName = `nova-net-${sandboxId.slice(-8)}`;
        const netRes = await this.runner.exec(
          [
            "network",
            "create",
            "--internal",
            "--label",
            MANAGED_LABEL,
            "--label",
            `nova-builder.sandbox=${sandboxId}`,
            networkName,
          ],
          { signal }
        );
        if (netRes.exitCode !== 0) {
          throw new Error(`Failed to create isolated sandbox network: ${netRes.stderr}`);
        }
        snapshot.networkName = networkName;

        const pgName = `nova-pg-${sandboxId.slice(-8)}`;
        const pgPassword = `nova_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
        const pgRes = await this.runner.exec(
          [
            "run",
            "-d",
            "--rm",
            "--name",
            pgName,
            "--label",
            MANAGED_LABEL,
            "--label",
            `nova-builder.project=${projectId}`,
            "--label",
            `nova-builder.sandbox=${sandboxId}`,
            "--network",
            networkName,
            "--memory",
            "256m",
            "--cpus",
            "0.5",
            "--pids-limit",
            "64",
            "-e",
            "POSTGRES_USER=nova",
            "-e",
            `POSTGRES_PASSWORD=${pgPassword}`,
            "-e",
            "POSTGRES_DB=nova_app",
            this.postgresImage,
          ],
          { signal }
        );
        if (pgRes.exitCode !== 0) {
          throw new Error(`Failed to start isolated PostgreSQL container: ${pgRes.stderr}`);
        }
        pgContainerId = pgRes.stdout.trim();
        snapshot.postgresContainerId = pgContainerId;
      }

      this.transition(snapshot, "starting", `Starting container ${containerName} (${image}).`);

      const env: Record<string, string> = {
        NODE_ENV: "development",
        NOVA_SANDBOX: "docker-oci",
        NOVA_PROJECT_ID: projectId,
      };
      if (pgContainerId) {
        env.PGHOST = `nova-pg-${sandboxId.slice(-8)}`;
        env.PGPORT = "5432";
        env.PGDATABASE = "nova_app";
        env.PGUSER = "nova";
      }

      const runArgs = this.buildDockerRunArgs({
        containerName,
        projectId,
        sandboxId,
        workspaceDir,
        image,
        networkName,
        networkPolicy,
        limits,
        env,
        command: ["node", "-e", "setInterval(() => {}, 60000)"],
      });

      const runRes = await this.runner.exec(runArgs, { signal });
      if (runRes.canceled) {
        throw new Error("Sandbox startup canceled.");
      }
      if (runRes.exitCode !== 0) {
        throw new Error(
          `Container failed to start (exit ${runRes.exitCode}): ${runRes.stderr || runRes.stdout}`
        );
      }

      snapshot.containerId = runRes.stdout.trim() || containerName;
      this.transition(snapshot, "running", `Container ${snapshot.containerId.slice(0, 12)} running.`);

      const expirationTimer = setTimeout(() => {
        void this.stop(projectId);
      }, limits.maxDurationMs);
      expirationTimer.unref?.();

      this.instances.set(projectId, {
        snapshot,
        workspaceDir,
        expirationTimer,
      });

      const health = await this.healthCheck(projectId);
      snapshot.health = health;
      if (health.healthy) {
        this.transition(snapshot, "healthy", "Sandbox health check passed.");
      }

      return structuredClone(snapshot);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      snapshot.lastError = msg;
      this.transition(snapshot, "failed", msg, "stderr");
      if (pgContainerId) {
        await this.runner.exec(["rm", "-f", pgContainerId]).catch(() => {});
      }
      if (networkName) {
        await this.runner.exec(["network", "rm", networkName]).catch(() => {});
      }
      this.instances.set(projectId, {
        snapshot,
        workspaceDir,
        expirationTimer: null,
      });
      return structuredClone(snapshot);
    }
  }

  public inspect(projectId: string): SandboxInstanceSnapshot | null {
    const rec = this.instances.get(projectId);
    return rec ? structuredClone(rec.snapshot) : null;
  }

  public async healthCheck(projectId: string): Promise<SandboxHealthReport> {
    const now = new Date().toISOString();
    const rec = this.instances.get(projectId);
    if (!rec || !rec.snapshot.containerId) {
      return {
        sandboxId: rec?.snapshot.sandboxId ?? "none",
        projectId,
        backend: "docker-oci",
        healthy: false,
        status: "stopped",
        checkedAt: now,
        details: "No active container sandbox for this project.",
      };
    }

    const res = await this.runner.exec(
      ["inspect", "--format", "{{.State.Running}}", rec.snapshot.containerId],
      { timeoutMs: 5_000 }
    );
    const running = res.exitCode === 0 && res.stdout.trim() === "true";
    const report: SandboxHealthReport = {
      sandboxId: rec.snapshot.sandboxId,
      projectId,
      backend: "docker-oci",
      healthy: running,
      status: running ? "healthy" : "unhealthy",
      checkedAt: now,
      details: running
        ? `Container ${rec.snapshot.containerId.slice(0, 12)} is running.`
        : `Container is not running (${(res.stderr || res.stdout || "stopped").trim()}).`,
    };
    rec.snapshot.health = report;
    if (
      rec.snapshot.state === "running" ||
      rec.snapshot.state === "healthy" ||
      rec.snapshot.state === "unhealthy"
    ) {
      this.transition(rec.snapshot, running ? "healthy" : "unhealthy");
    }
    return report;
  }

  public async syncFiles(
    projectId: string,
    files: RuntimeFileInput[],
    deletedPaths?: string[]
  ): Promise<{ synced: number; removed: number }> {
    const validId = validateSandboxProjectId(projectId);
    const rec = this.instances.get(validId);
    if (!rec) {
      throw new Error(`No active container sandbox for project "${validId}".`);
    }
    validateSandboxMountPath(rec.workspaceDir, this.workspaceBaseDir);
    const written = this.materializer.syncFiles(rec.workspaceDir, files, deletedPaths ?? []);
    rec.snapshot.updatedAt = new Date().toISOString();
    return {
      synced: written.length,
      removed: (deletedPaths ?? []).length,
    };
  }

  public async stop(projectId: string): Promise<SandboxInstanceSnapshot | null> {
    const rec = this.instances.get(projectId);
    if (!rec) return null;

    if (rec.expirationTimer) {
      clearTimeout(rec.expirationTimer);
      rec.expirationTimer = null;
    }

    if (rec.snapshot.state !== "stopped" && rec.snapshot.state !== "unavailable") {
      if (rec.snapshot.state !== "stopping") {
        this.transition(rec.snapshot, "stopping", "Stopping container sandbox.");
      }
      if (rec.snapshot.containerId) {
        await this.runner.exec(["rm", "-f", rec.snapshot.containerId], {
          timeoutMs: 10_000,
        });
      }
      if (rec.snapshot.postgresContainerId) {
        await this.runner.exec(["rm", "-f", rec.snapshot.postgresContainerId], {
          timeoutMs: 10_000,
        });
      }
      if (rec.snapshot.networkName) {
        await this.runner.exec(["network", "rm", rec.snapshot.networkName], {
          timeoutMs: 10_000,
        });
      }
      this.transition(rec.snapshot, "stopped", "Container sandbox stopped and removed.");
    }

    try {
      rmSync(rec.workspaceDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }

    const finalSnapshot = structuredClone(rec.snapshot);
    this.instances.delete(projectId);
    return finalSnapshot;
  }

  public async cleanupStale(): Promise<SandboxCleanupReport> {
    const checkedAt = new Date().toISOString();
    const removedContainers: string[] = [];
    const removedNetworks: string[] = [];
    const errors: string[] = [];

    const activeIds = new Set<string>();
    for (const rec of this.instances.values()) {
      if (rec.snapshot.containerId) activeIds.add(rec.snapshot.containerId);
      if (rec.snapshot.postgresContainerId) activeIds.add(rec.snapshot.postgresContainerId);
    }

    const psRes = await this.runner.exec(
      ["ps", "-a", "--filter", `label=${MANAGED_LABEL}`, "--format", "{{.ID}}"],
      { timeoutMs: 8_000 }
    );
    if (psRes.notFound || psRes.exitCode !== 0) {
      return {
        removedContainers,
        removedNetworks,
        errors: psRes.notFound ? [] : [psRes.stderr || "Unable to list containers."],
        checkedAt,
      };
    }

    const listedIds = psRes.stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);

    for (const id of listedIds) {
      if (activeIds.has(id)) continue;
      const rmRes = await this.runner.exec(["rm", "-f", id], { timeoutMs: 8_000 });
      if (rmRes.exitCode === 0) {
        removedContainers.push(id);
      } else {
        errors.push(`Failed to remove stale container ${id}: ${rmRes.stderr}`);
      }
    }

    const netRes = await this.runner.exec(
      ["network", "ls", "--filter", `label=${MANAGED_LABEL}`, "--format", "{{.Name}}"],
      { timeoutMs: 8_000 }
    );
    if (netRes.exitCode === 0) {
      const activeNets = new Set(
        Array.from(this.instances.values())
          .map((r) => r.snapshot.networkName)
          .filter((n): n is string => Boolean(n))
      );
      const nets = netRes.stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      for (const net of nets) {
        if (activeNets.has(net)) continue;
        const rmNet = await this.runner.exec(["network", "rm", net], { timeoutMs: 8_000 });
        if (rmNet.exitCode === 0) {
          removedNetworks.push(net);
        } else {
          errors.push(`Failed to remove stale network ${net}: ${rmNet.stderr}`);
        }
      }
    }

    return { removedContainers, removedNetworks, errors, checkedAt };
  }

  public listInstances(): SandboxInstanceSnapshot[] {
    return Array.from(this.instances.values()).map((r) =>
      structuredClone(r.snapshot)
    );
  }

  public async shutdownAll(): Promise<void> {
    const ids = Array.from(this.instances.keys());
    await Promise.all(ids.map((id) => this.stop(id)));
  }

  public async getCapabilitiesSummary(
    activeLocalCount = 0
  ): Promise<SandboxCapabilities> {
    const det = await this.detectCapabilities();
    return {
      dockerAvailable: det.available,
      daemonReachable: det.daemonReachable,
      dockerVersion: det.version,
      reason: det.reason,
      supportedBackends: det.daemonReachable
        ? ["local-process", "docker-oci"]
        : ["local-process"],
      recommendedBackend: det.daemonReachable ? "docker-oci" : "local-process",
      maxConcurrentSandboxes: this.maxConcurrentSandboxes,
      activeSandboxCount: this.instances.size + activeLocalCount,
    };
  }
}
