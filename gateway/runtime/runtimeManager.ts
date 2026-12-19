import {
  spawn,
  type ChildProcess,
  type SpawnOptions,
} from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  detectProjectRuntime,
  isReloadRelevantPath,
  SUPPORTED_RUNTIME_CAPABILITIES,
  validateRuntimeConfig,
} from "../../src/core/runtime/compatibility.js";
import {
  createIdleRuntimeStatus,
  type RuntimeAdapterId,
  type RuntimeBrowserDiagnosticInput,
  type RuntimeConfig,
  type RuntimeDiagnostic,
  type RuntimeErrorCode,
  type RuntimeFileInput,
  type RuntimeLogEntry,
  type RuntimeState,
  type RuntimeStatusPayload,
  type RuntimeStatusSnapshot,
  type RuntimeStreamEvent,
} from "../../src/core/runtime/contracts.js";
import {
  appendBounded,
  createRuntimeDiagnostic,
  MAX_RUNTIME_DIAGNOSTICS,
  MAX_RUNTIME_LOGS,
  redactRuntimeText,
} from "../../src/core/runtime/diagnostics.js";
import {
  assertRuntimeStateTransition,
  isRuntimeActiveState,
} from "../../src/core/runtime/lifecycle.js";
import { buildScrubbedRuntimeEnv } from "./envScrubber.js";
import {
  WorkspaceMaterializer,
  WorkspaceSecurityError,
} from "./workspaceMaterializer.js";

export type SpawnFunction = (
  command: string,
  args: readonly string[],
  options: SpawnOptions
) => ChildProcess;

export interface RuntimeManagerOptions {
  hostEnv?: Record<string, string | undefined>;
  workspaceBaseDir?: string;
  resolveRoot?: string;
  maxConcurrentRuntimes?: number;
  defaultStartupTimeoutMs?: number;
  spawnImpl?: SpawnFunction;
  fetchImpl?: typeof fetch;
}

interface ManagedRuntimeRecord {
  projectId: string;
  status: RuntimeStatusSnapshot;
  logs: RuntimeLogEntry[];
  diagnostics: RuntimeDiagnostic[];
  child: ChildProcess | null;
  workspaceRoot: string | null;
  stoppingExplicitly: boolean;
  startPromise: Promise<RuntimeStatusPayload> | null;
  listeners: Set<(event: RuntimeStreamEvent) => void>;
}

const DEFAULT_MAX_CONCURRENT = 5;
const DEFAULT_STARTUP_TIMEOUT_MS = 15_000;
const READY_PREFIX = "__NOVA_READY__:";
const BOOT_ERROR_PREFIX = "__NOVA_BOOT_ERROR__:";
const DIAG_PREFIX = "__NOVA_DIAG__:";

function resolveWorkerLaunchSpec(): { command: string; args: string[] } {
  const currentFile = fileURLToPath(import.meta.url);
  const currentDir = path.dirname(currentFile);

  if (currentFile.endsWith(".js")) {
    const jsWorker = path.join(currentDir, "previewWorker.js");
    return { command: process.execPath, args: [jsWorker] };
  }

  const tsWorker = path.join(currentDir, "previewWorker.ts");
  const compiledWorker = path.resolve(
    process.cwd(),
    "dist-gateway/gateway/runtime/previewWorker.js"
  );
  if (existsSync(tsWorker)) {
    const req = createRequire(import.meta.url);
    const tsxLoaderUrl = pathToFileURL(req.resolve("tsx")).href;
    return { command: process.execPath, args: ["--import", tsxLoaderUrl, tsWorker] };
  }
  return { command: process.execPath, args: [compiledWorker] };
}

export class RuntimeManager {
  private readonly records = new Map<string, ManagedRuntimeRecord>();
  private readonly materializer: WorkspaceMaterializer;
  private readonly hostEnv: Record<string, string | undefined>;
  private readonly resolveRoot: string;
  private readonly maxConcurrent: number;
  private readonly defaultStartupTimeoutMs: number;
  private readonly spawnImpl: SpawnFunction;
  private readonly fetchImpl: typeof fetch;

  constructor(options: RuntimeManagerOptions = {}) {
    this.hostEnv = options.hostEnv ?? process.env;
    this.materializer = new WorkspaceMaterializer(options.workspaceBaseDir);
    this.resolveRoot = options.resolveRoot ?? process.cwd();
    this.maxConcurrent = options.maxConcurrentRuntimes ?? DEFAULT_MAX_CONCURRENT;
    this.defaultStartupTimeoutMs =
      options.defaultStartupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;
    this.spawnImpl = options.spawnImpl ?? spawn;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private getOrCreateRecord(projectId: string): ManagedRuntimeRecord {
    let record = this.records.get(projectId);
    if (!record) {
      record = {
        projectId,
        status: createIdleRuntimeStatus(projectId),
        logs: [],
        diagnostics: [],
        child: null,
        workspaceRoot: null,
        stoppingExplicitly: false,
        startPromise: null,
        listeners: new Set(),
      };
      this.records.set(projectId, record);
    }
    return record;
  }

  private emit(record: ManagedRuntimeRecord, event: RuntimeStreamEvent): void {
    for (const listener of record.listeners) {
      try {
        listener(event);
      } catch {
        // Ignore subscriber errors
      }
    }
  }

  private transition(
    record: ManagedRuntimeRecord,
    nextState: RuntimeState,
    patch: Partial<RuntimeStatusSnapshot> = {}
  ): void {
    assertRuntimeStateTransition(record.status.state, nextState);
    record.status = {
      ...record.status,
      ...patch,
      state: nextState,
      updatedAt: new Date().toISOString(),
    };
    this.emit(record, { type: "status", status: record.status });
  }

  private appendLog(
    record: ManagedRuntimeRecord,
    stream: "stdout" | "stderr" | "system",
    rawMessage: string
  ): void {
    const message = redactRuntimeText(rawMessage).trim();
    if (!message) return;
    const entry: RuntimeLogEntry = {
      id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
      stream,
      message: message.slice(0, 4000),
    };
    record.logs = appendBounded(record.logs, entry, MAX_RUNTIME_LOGS);
    this.emit(record, { type: "log", log: entry });
  }

  private appendDiagnostic(
    record: ManagedRuntimeRecord,
    diagnostic: RuntimeDiagnostic
  ): void {
    record.diagnostics = appendBounded(
      record.diagnostics,
      diagnostic,
      MAX_RUNTIME_DIAGNOSTICS
    );
    this.emit(record, { type: "diagnostic", diagnostic });
  }

  private buildPayload(record: ManagedRuntimeRecord): RuntimeStatusPayload {
    return {
      status: { ...record.status },
      logs: [...record.logs],
      diagnostics: [...record.diagnostics],
      capabilities: [...SUPPORTED_RUNTIME_CAPABILITIES],
    };
  }

  public getStatus(projectId: string): RuntimeStatusPayload {
    const record = this.getOrCreateRecord(projectId);
    return this.buildPayload(record);
  }

  public subscribe(
    projectId: string,
    listener: (event: RuntimeStreamEvent) => void
  ): () => void {
    const record = this.getOrCreateRecord(projectId);
    record.listeners.add(listener);
    return () => {
      record.listeners.delete(listener);
    };
  }

  public clearDiagnostics(projectId: string): RuntimeStatusPayload {
    const record = this.getOrCreateRecord(projectId);
    record.diagnostics = [];
    record.logs = [];
    return this.buildPayload(record);
  }

  public reportBrowserDiagnostic(
    input: RuntimeBrowserDiagnosticInput
  ): RuntimeDiagnostic {
    const record = this.getOrCreateRecord(input.projectId);
    if (
      !record.status.previewToken ||
      input.token !== record.status.previewToken
    ) {
      throw new WorkspaceSecurityError(
        "Invalid or expired runtime preview diagnostic token."
      );
    }

    const diag = createRuntimeDiagnostic({
      severity: input.severity,
      category: input.category,
      message: input.message,
      projectId: input.projectId,
      runtimeId: record.status.runtimeId,
      filePath: input.filePath,
      line: input.line,
      column: input.column,
      stack: input.stack,
      source: "browser",
      workspaceRoot: record.workspaceRoot ?? undefined,
    });
    this.appendDiagnostic(record, diag);
    return diag;
  }

  private countActiveRuntimes(excludeProjectId?: string): number {
    let count = 0;
    for (const [pid, rec] of this.records.entries()) {
      if (pid === excludeProjectId) continue;
      if (isRuntimeActiveState(rec.status.state)) count += 1;
    }
    return count;
  }

  public async start(
    projectId: string,
    files: readonly RuntimeFileInput[],
    rawConfig?: unknown,
    signal?: AbortSignal
  ): Promise<RuntimeStatusPayload> {
    const record = this.getOrCreateRecord(projectId);

    // Single-instance protection: never spawn duplicate processes
    if (record.startPromise) {
      return record.startPromise;
    }
    if (record.status.state === "running" || record.status.state === "reloading") {
      return this.buildPayload(record);
    }

    const configCheck = validateRuntimeConfig(rawConfig);
    if (!configCheck.valid) {
      const msg = configCheck.errors.join(" ");
      this.failRuntime(record, "invalid_config", msg, false);
      return this.buildPayload(record);
    }
    const config: RuntimeConfig = configCheck.config;

    if (this.countActiveRuntimes(projectId) >= this.maxConcurrent) {
      this.failRuntime(
        record,
        "runtime_limit_reached",
        `Maximum concurrent runtimes (${this.maxConcurrent}) reached. Stop another project runtime first.`,
        true
      );
      return this.buildPayload(record);
    }

    const compat = detectProjectRuntime(files);
    if (!compat.supported || !compat.adapterId) {
      const msg =
        compat.issues.join(" ") || "Project is not supported by Phase 5 runtimes.";
      this.failRuntime(record, "unsupported_project", msg, false);
      return this.buildPayload(record);
    }

    const adapterId: RuntimeAdapterId = config.adapterId ?? compat.adapterId;

    const promise = this.performStart(record, files, adapterId, config, signal)
      .finally(() => {
        record.startPromise = null;
      });
    record.startPromise = promise;
    return promise;
  }

  private failRuntime(
    record: ManagedRuntimeRecord,
    code: RuntimeErrorCode,
    message: string,
    retryable: boolean,
    details?: string
  ): void {
    const errorObj = { code, message, details, retryable };
    if (record.status.state !== "failed") {
      if (record.status.state === "stopped") {
        // stopped -> preparing -> failed is not needed; record error on failed from idle/active
        record.status = {
          ...record.status,
          state: "failed",
          error: errorObj,
          previewUrl: null,
          pid: null,
          port: null,
          updatedAt: new Date().toISOString(),
        };
        this.emit(record, { type: "status", status: record.status });
      } else {
        this.transition(record, "failed", {
          error: errorObj,
          previewUrl: null,
          pid: null,
          port: null,
        });
      }
    } else {
      record.status = {
        ...record.status,
        error: errorObj,
        updatedAt: new Date().toISOString(),
      };
      this.emit(record, { type: "status", status: record.status });
    }

    this.appendDiagnostic(
      record,
      createRuntimeDiagnostic({
        severity: "error",
        category: "lifecycle",
        message,
        projectId: record.projectId,
        runtimeId: record.status.runtimeId,
        source: "lifecycle",
      })
    );
  }

  private async performStart(
    record: ManagedRuntimeRecord,
    files: readonly RuntimeFileInput[],
    adapterId: RuntimeAdapterId,
    config: RuntimeConfig,
    signal?: AbortSignal
  ): Promise<RuntimeStatusPayload> {
    const runtimeId = `rt-${randomUUID().slice(0, 8)}`;
    const previewToken = randomBytes(16).toString("hex");
    const startupTimeoutMs =
      config.startupTimeoutMs ?? this.defaultStartupTimeoutMs;

    record.stoppingExplicitly = false;
    this.transition(record, "preparing", {
      runtimeId,
      adapterId,
      error: null,
      previewUrl: null,
      previewToken,
      port: null,
      pid: null,
    });
    this.appendLog(record, "system", `Preparing ${adapterId} workspace...`);

    if (signal?.aborted) {
      this.failRuntime(record, "cancelled", "Runtime start was cancelled.", true);
      return this.buildPayload(record);
    }

    let workspaceRoot: string;
    try {
      workspaceRoot = this.materializer.materializeProject(record.projectId, files);
      record.workspaceRoot = workspaceRoot;
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Failed to materialize workspace.";
      this.failRuntime(record, "invalid_path", msg, false);
      return this.buildPayload(record);
    }

    this.transition(record, "starting");
    this.appendLog(record, "system", "Starting isolated local preview worker...");

    const workerSpec = resolveWorkerLaunchSpec();
    const env = buildScrubbedRuntimeEnv(this.hostEnv, {
      NOVA_RUNTIME_WORKSPACE: workspaceRoot,
      NOVA_RUNTIME_PORT: String(config.port ?? 0),
      NOVA_RUNTIME_TOKEN: previewToken,
      NOVA_RUNTIME_ADAPTER: adapterId,
      NOVA_RUNTIME_RESOLVE_ROOT: this.resolveRoot,
    });

    const child = this.spawnImpl(workerSpec.command, workerSpec.args, {
      cwd: workspaceRoot,
      env,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    record.child = child;

    return new Promise<RuntimeStatusPayload>((resolve) => {
      let settled = false;
      let stdoutBuf = "";
      let stderrBuf = "";

      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        resolve(this.buildPayload(record));
      };

      const onAbort = () => {
        if (settled) return;
        record.stoppingExplicitly = true;
        this.terminateChild(child);
        record.child = null;
        this.materializer.cleanupProject(record.projectId);
        record.workspaceRoot = null;
        this.failRuntime(record, "cancelled", "Runtime start was cancelled by user.", true);
        finish();
      };
      signal?.addEventListener("abort", onAbort, { once: true });

      const timer = setTimeout(() => {
        if (settled) return;
        record.stoppingExplicitly = true;
        this.terminateChild(child);
        record.child = null;
        this.materializer.cleanupProject(record.projectId);
        record.workspaceRoot = null;
        this.failRuntime(
          record,
          "startup_timeout",
          `Runtime failed to start within ${startupTimeoutMs}ms.`,
          true
        );
        finish();
      }, startupTimeoutMs);

      const handleStdoutLine = (line: string) => {
        if (line.startsWith(READY_PREFIX)) {
          try {
            const data = JSON.parse(line.slice(READY_PREFIX.length)) as {
              port: number;
              pid: number;
            };
            const previewUrl = `http://127.0.0.1:${data.port}/`;
            this.transition(record, "running", {
              port: data.port,
              pid: data.pid,
              previewUrl,
              startedAt: new Date().toISOString(),
              error: null,
            });
            this.appendLog(
              record,
              "system",
              `Preview server running at ${previewUrl} (pid ${data.pid}).`
            );
            finish();
            return;
          } catch {
            // Fall through to normal log
          }
        }
        this.appendLog(record, "stdout", line);
      };

      const handleStderrLine = (line: string) => {
        if (line.startsWith(BOOT_ERROR_PREFIX)) {
          try {
            const data = JSON.parse(line.slice(BOOT_ERROR_PREFIX.length)) as {
              code: string;
              message: string;
            };
            const code: RuntimeErrorCode =
              data.code === "EADDRINUSE" ? "port_conflict" : "process_crashed";
            record.child = null;
            this.failRuntime(record, code, data.message, true);
            finish();
            return;
          } catch {
            // Fall through
          }
        }
        if (line.startsWith(DIAG_PREFIX)) {
          try {
            const parsed = JSON.parse(line.slice(DIAG_PREFIX.length)) as {
              severity: "error" | "warning" | "info";
              category: RuntimeDiagnostic["category"];
              message: string;
              filePath?: string;
              line?: number;
              column?: number;
              stack?: string;
              source: RuntimeDiagnostic["source"];
            };
            this.appendDiagnostic(
              record,
              createRuntimeDiagnostic({
                ...parsed,
                projectId: record.projectId,
                runtimeId: record.status.runtimeId,
                workspaceRoot: record.workspaceRoot ?? undefined,
              })
            );
            return;
          } catch {
            // Fall through
          }
        }
        this.appendLog(record, "stderr", line);
      };

      child.stdout?.on("data", (chunk: Buffer | string) => {
        stdoutBuf += chunk.toString();
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop() ?? "";
        for (const l of lines) handleStdoutLine(l);
      });

      child.stderr?.on("data", (chunk: Buffer | string) => {
        stderrBuf += chunk.toString();
        const lines = stderrBuf.split(/\r?\n/);
        stderrBuf = lines.pop() ?? "";
        for (const l of lines) handleStderrLine(l);
      });

      child.on("error", (err: Error) => {
        record.child = null;
        if (!settled) {
          this.failRuntime(
            record,
            "process_crashed",
            `Failed to spawn runtime process: ${err.message}`,
            true
          );
          finish();
        }
      });

      child.on("exit", (exitCode, exitSignal) => {
        if (record.child === child) {
          record.child = null;
        }
        if (record.stoppingExplicitly) {
          return;
        }
        const reason =
          exitSignal !== null
            ? `Runtime process exited unexpectedly due to signal ${exitSignal}.`
            : `Runtime process exited unexpectedly with code ${exitCode ?? "unknown"}.`;
        this.appendLog(record, "system", reason);
        if (record.status.state !== "failed" && record.status.state !== "stopped") {
          this.failRuntime(record, "process_crashed", reason, true);
        }
        if (!settled) finish();
      });
    });
  }

  private terminateChild(child: ChildProcess | null): Promise<void> {
    if (!child || child.killed || child.exitCode !== null) {
      return Promise.resolve();
    }

    return new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(killTimer);
        resolve();
      };

      child.once("exit", finish);
      try {
        child.kill("SIGTERM");
      } catch {
        finish();
        return;
      }

      const killTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
        finish();
      }, 1_500);
      killTimer.unref?.();
    });
  }

  public async stop(projectId: string): Promise<RuntimeStatusPayload> {
    const record = this.getOrCreateRecord(projectId);
    const state = record.status.state;

    if (state === "idle" || state === "stopped") {
      this.materializer.cleanupProject(projectId);
      record.workspaceRoot = null;
      return this.buildPayload(record);
    }

    record.stoppingExplicitly = true;

    if (state !== "stopping") {
      this.transition(record, "stopping");
    }
    this.appendLog(record, "system", "Stopping local runtime...");

    const child = record.child;
    record.child = null;
    await this.terminateChild(child);

    this.materializer.cleanupProject(projectId);
    record.workspaceRoot = null;

    this.transition(record, "stopped", {
      previewUrl: null,
      previewToken: null,
      port: null,
      pid: null,
    });
    this.appendLog(record, "system", "Runtime stopped and temporary workspace cleaned up.");

    return this.buildPayload(record);
  }

  public async restart(
    projectId: string,
    files: readonly RuntimeFileInput[],
    rawConfig?: unknown,
    signal?: AbortSignal
  ): Promise<RuntimeStatusPayload> {
    await this.stop(projectId);
    return this.start(projectId, files, rawConfig, signal);
  }

  public async syncFiles(
    projectId: string,
    files: readonly RuntimeFileInput[],
    deletedPaths: readonly string[] = []
  ): Promise<{ synced: boolean; reloaded: boolean; status: RuntimeStatusSnapshot }> {
    const record = this.getOrCreateRecord(projectId);
    if (
      (record.status.state !== "running" && record.status.state !== "reloading") ||
      !record.workspaceRoot ||
      !record.status.previewUrl ||
      !record.status.previewToken
    ) {
      return { synced: false, reloaded: false, status: { ...record.status } };
    }

    const relevantFiles = files.filter((f) => isReloadRelevantPath(f.path));
    const relevantDeletes = deletedPaths.filter((p) => isReloadRelevantPath(p));

    if (relevantFiles.length === 0 && relevantDeletes.length === 0) {
      return { synced: false, reloaded: false, status: { ...record.status } };
    }

    const changedPaths = this.materializer.syncFiles(
      record.workspaceRoot,
      relevantFiles,
      relevantDeletes
    );

    if (changedPaths.length === 0) {
      return { synced: false, reloaded: false, status: { ...record.status } };
    }

    if (record.status.state === "running") {
      this.transition(record, "reloading");
    }

    let reloaded = false;
    try {
      const reloadUrl = new URL("/__nova_reload", record.status.previewUrl).toString();
      const res = await this.fetchImpl(reloadUrl, {
        method: "POST",
        headers: {
          "x-nova-runtime-token": record.status.previewToken,
        },
      });
      reloaded = res.ok;
    } catch {
      reloaded = false;
    }

    const now = new Date().toISOString();
    if (record.status.state === "reloading") {
      this.transition(record, "running", {
        reloadCount: record.status.reloadCount + 1,
        lastSyncedAt: now,
      });
    }

    this.appendLog(
      record,
      "system",
      `Synced ${changedPaths.length} file(s) (${changedPaths.slice(0, 3).join(", ")}${changedPaths.length > 3 ? ", ..." : ""}) and triggered live reload.`
    );
    this.emit(record, { type: "reload", timestamp: now, changedPaths });

    return { synced: true, reloaded, status: { ...record.status } };
  }

  public async cleanupProject(projectId: string): Promise<void> {
    if (this.records.has(projectId)) {
      await this.stop(projectId);
      this.records.delete(projectId);
    } else {
      this.materializer.cleanupProject(projectId);
    }
  }

  public async shutdownAll(): Promise<void> {
    const ids = [...this.records.keys()];
    await Promise.all(ids.map((id) => this.stop(id)));
    this.materializer.cleanupAll();
  }
}
