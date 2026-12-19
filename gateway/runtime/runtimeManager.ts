import http from "node:http";
import {
  spawn,
  type ChildProcess,
  type SpawnOptions,
} from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { discoverApiRoutes } from "../../src/core/fullstack/apiContract.js";
import { buildDependencyInstallPlan } from "../../src/core/fullstack/dependencyManager.js";
import { validateProjectEnv } from "../../src/core/fullstack/envConfig.js";
import {
  detectProjectRuntime,
  isBackendSourcePath,
  isReloadRelevantPath,
  SUPPORTED_RUNTIME_CAPABILITIES,
  validateRuntimeConfig,
} from "../../src/core/runtime/compatibility.js";
import {
  createIdleRuntimeStatus,
  type ApiTestRequest,
  type ApiTestResponse,
  type DatabaseInspectionPayload,
  type DatabaseSamplePayload,
  type DependencyInstallPlan,
  type DependencyInstallResult,
  type MigrationPreview,
  type MigrationRecord,
  type RuntimeAdapterId,
  type RuntimeBrowserDiagnosticInput,
  type RuntimeConfig,
  type RuntimeDiagnostic,
  type RuntimeErrorCode,
  type RuntimeFileInput,
  type RuntimeLogEntry,
  type RuntimeMode,
  type RuntimeServiceType,
  type RuntimeState,
  type RuntimeStatusPayload,
  type RuntimeStatusSnapshot,
  type RuntimeStreamEvent,
  type ServiceRuntimeStatus,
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
import {
  NpmPackageManagerAdapter,
  type PackageManagerAdapter,
} from "./dependencyInstaller.js";
import {
  buildProjectBackendEnv,
  buildScrubbedRuntimeEnv,
} from "./envScrubber.js";
import {
  SqliteDatabaseAdapter,
  type DatabaseAdapter,
} from "./sqliteAdapter.js";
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
  databaseAdapter?: DatabaseAdapter;
  packageManager?: PackageManagerAdapter;
}

interface ManagedRuntimeRecord {
  projectId: string;
  status: RuntimeStatusSnapshot;
  logs: RuntimeLogEntry[];
  diagnostics: RuntimeDiagnostic[];
  child: ChildProcess | null; // frontend preview worker
  backendChild: ChildProcess | null; // backend node worker
  workspaceRoot: string | null;
  stoppingExplicitly: boolean;
  restartingBackendExplicitly: boolean;
  restartingFrontendExplicitly: boolean;
  startPromise: Promise<RuntimeStatusPayload> | null;
  lastConfig: RuntimeConfig;
  lastFrontendRoot: string;
  lastBackendEntry: string | null;
  secretValues: string[];
  listeners: Set<(event: RuntimeStreamEvent) => void>;
}

const DEFAULT_MAX_CONCURRENT = 5;
const DEFAULT_STARTUP_TIMEOUT_MS = 15_000;
const READY_PREFIX = "__NOVA_READY__:";
const BOOT_ERROR_PREFIX = "__NOVA_BOOT_ERROR__:";
const DIAG_PREFIX = "__NOVA_DIAG__:";

function resolveWorkerLaunchSpec(
  workerBasename: "previewWorker" | "backendWorker"
): { command: string; args: string[] } {
  const currentFile = fileURLToPath(import.meta.url);
  const currentDir = path.dirname(currentFile);

  if (currentFile.endsWith(".js")) {
    const jsWorker = path.join(currentDir, `${workerBasename}.js`);
    return { command: process.execPath, args: [jsWorker] };
  }

  const tsWorker = path.join(currentDir, `${workerBasename}.ts`);
  const compiledWorker = path.resolve(
    process.cwd(),
    `dist-gateway/gateway/runtime/${workerBasename}.js`
  );
  if (existsSync(tsWorker)) {
    const req = createRequire(import.meta.url);
    const tsxLoaderUrl = pathToFileURL(req.resolve("tsx")).href;
    return { command: process.execPath, args: ["--import", tsxLoaderUrl, tsWorker] };
  }
  return { command: process.execPath, args: [compiledWorker] };
}

function createServiceStatus(
  state: RuntimeState = "idle",
  patch: Partial<ServiceRuntimeStatus> = {}
): ServiceRuntimeStatus {
  return {
    state,
    port: null,
    pid: null,
    url: null,
    healthUrl: null,
    startedAt: null,
    error: null,
    reloadCount: 0,
    ...patch,
  };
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
  private readonly dbAdapter: DatabaseAdapter;
  private readonly pkgManager: PackageManagerAdapter;

  constructor(options: RuntimeManagerOptions = {}) {
    this.hostEnv = options.hostEnv ?? process.env;
    this.materializer = new WorkspaceMaterializer(options.workspaceBaseDir);
    this.resolveRoot = options.resolveRoot ?? process.cwd();
    this.maxConcurrent = options.maxConcurrentRuntimes ?? DEFAULT_MAX_CONCURRENT;
    this.defaultStartupTimeoutMs =
      options.defaultStartupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;
    this.spawnImpl = options.spawnImpl ?? spawn;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.dbAdapter = options.databaseAdapter ?? new SqliteDatabaseAdapter();
    this.pkgManager = options.packageManager ?? new NpmPackageManagerAdapter();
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
        backendChild: null,
        workspaceRoot: null,
        stoppingExplicitly: false,
        restartingBackendExplicitly: false,
        restartingFrontendExplicitly: false,
        startPromise: null,
        lastConfig: {},
        lastFrontendRoot: "",
        lastBackendEntry: null,
        secretValues: [],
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
    rawMessage: string,
    serviceType?: RuntimeServiceType
  ): void {
    const message = redactRuntimeText(rawMessage, record.secretValues).trim();
    if (!message) return;
    const entry: RuntimeLogEntry = {
      id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
      stream,
      ...(serviceType ? { serviceType } : {}),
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
      serviceType: "frontend",
      filePath: input.filePath,
      line: input.line,
      column: input.column,
      stack: input.stack,
      source: "browser",
      workspaceRoot: record.workspaceRoot ?? undefined,
      extraSecrets: record.secretValues,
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

  private resolveEffectiveMode(
    adapterId: RuntimeAdapterId,
    requestedMode?: RuntimeMode
  ): RuntimeMode {
    if (requestedMode) return requestedMode;
    if (adapterId === "fullstack-react-node") return "fullstack";
    if (adapterId === "node-api") return "backend";
    return "frontend";
  }

  public async start(
    projectId: string,
    files: readonly RuntimeFileInput[],
    rawConfig?: unknown,
    signal?: AbortSignal
  ): Promise<RuntimeStatusPayload> {
    const record = this.getOrCreateRecord(projectId);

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
        compat.issues.join(" ") || "Project is not supported by local runtimes.";
      this.failRuntime(record, "unsupported_project", msg, false);
      return this.buildPayload(record);
    }

    const adapterId: RuntimeAdapterId = config.adapterId ?? compat.adapterId;
    const mode = this.resolveEffectiveMode(adapterId, config.mode);

    if (mode === "backend" && !compat.backendEntry) {
      this.failRuntime(
        record,
        "missing_entry_point",
        "Cannot start in backend mode: no Node.js HTTP backend entry point found.",
        false
      );
      return this.buildPayload(record);
    }
    if (mode === "frontend" && !compat.hasFrontend) {
      this.failRuntime(
        record,
        "missing_entry_point",
        "Cannot start in frontend mode: no index.html found.",
        false
      );
      return this.buildPayload(record);
    }

    const promise = this.performStart(
      record,
      files,
      adapterId,
      mode,
      compat.frontendRoot ?? "",
      compat.backendEntry ?? null,
      Boolean(compat.hasDatabase),
      config,
      signal
    ).finally(() => {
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
    details?: string,
    serviceType?: RuntimeServiceType
  ): void {
    const safeMsg = redactRuntimeText(message, record.secretValues);
    const errorObj = { code, message: safeMsg, details, retryable };
    if (record.status.state !== "failed") {
      if (record.status.state === "stopped") {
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
        serviceType,
        message: safeMsg,
        projectId: record.projectId,
        runtimeId: record.status.runtimeId,
        errorCode: code,
        source: "lifecycle",
        extraSecrets: record.secretValues,
      })
    );
  }

  private async performStart(
    record: ManagedRuntimeRecord,
    files: readonly RuntimeFileInput[],
    adapterId: RuntimeAdapterId,
    mode: RuntimeMode,
    frontendRoot: string,
    backendEntry: string | null,
    hasDatabase: boolean,
    config: RuntimeConfig,
    signal?: AbortSignal
  ): Promise<RuntimeStatusPayload> {
    const runtimeId = `rt-${randomUUID().slice(0, 8)}`;
    const previewToken = randomBytes(16).toString("hex");
    record.stoppingExplicitly = false;
    record.lastConfig = config;
    record.lastFrontendRoot = frontendRoot;
    record.lastBackendEntry = backendEntry;
    record.secretValues = [];

    const detectedRoutes = discoverApiRoutes(files);

    // Emit env validation warnings if any required project vars are missing
    const envReport = validateProjectEnv(files, config.envVars ?? {});
    for (const missing of envReport.missingRequired) {
      this.appendDiagnostic(
        record,
        createRuntimeDiagnostic({
          severity: "warning",
          category: "env",
          serviceType: "backend",
          message: `Required environment variable "${missing}" from .env.example is not configured.`,
          filePath: ".env.example",
          projectId: record.projectId,
          runtimeId,
          source: "lifecycle",
        })
      );
    }

    this.transition(record, "preparing", {
      runtimeId,
      adapterId,
      mode,
      previewToken,
      error: null,
      previewUrl: null,
      port: null,
      pid: null,
      frontend:
        mode === "frontend" || mode === "fullstack"
          ? createServiceStatus("preparing")
          : null,
      backend:
        mode === "backend" || mode === "fullstack"
          ? createServiceStatus("preparing")
          : null,
      apiBasePath: mode === "fullstack" ? "/api" : null,
      routes: detectedRoutes,
    });
    this.appendLog(
      record,
      "system",
      `Preparing ${mode} runtime (${adapterId})...`,
      mode === "backend" ? "backend" : "frontend"
    );

    if (signal?.aborted) {
      this.failRuntime(record, "cancelled", "Runtime start was cancelled.", true);
      return this.buildPayload(record);
    }

    let workspaceRoot: string;
    try {
      workspaceRoot = this.materializer.materializeProject(
        record.projectId,
        files
      );
      record.workspaceRoot = workspaceRoot;
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Failed to materialize project workspace.";
      this.failRuntime(
        record,
        err instanceof WorkspaceSecurityError ? "invalid_path" : "unknown",
        msg,
        false
      );
      return this.buildPayload(record);
    }

    if (signal?.aborted) {
      this.materializer.cleanupProject(record.projectId);
      record.workspaceRoot = null;
      this.failRuntime(record, "cancelled", "Runtime start was cancelled.", true);
      return this.buildPayload(record);
    }

    this.transition(record, "starting");
    const startupTimeoutMs =
      config.startupTimeoutMs ?? this.defaultStartupTimeoutMs;

    // Step 1: Start backend first when mode is "backend" or "fullstack"
    let backendStatus: ServiceRuntimeStatus | null = null;
    if ((mode === "backend" || mode === "fullstack") && backendEntry) {
      try {
        backendStatus = await this.spawnBackendWorker(
          record,
          workspaceRoot,
          backendEntry,
          config,
          startupTimeoutMs,
          signal
        );
      } catch (err) {
        const errInfo = err as { code?: RuntimeErrorCode; message?: string };
        await this.terminateChild(record.backendChild);
        record.backendChild = null;
        this.failRuntime(
          record,
          errInfo.code ?? "process_crashed",
          errInfo.message ?? "Backend runtime failed to start.",
          true,
          undefined,
          "backend"
        );
        record.status = {
          ...record.status,
          backend: createServiceStatus("failed", {
            error: record.status.error,
          }),
        };
        this.emit(record, { type: "status", status: record.status });
        return this.buildPayload(record);
      }
    }

    // Inspect SQLite database status after backend boot (migrations may have run)
    const dbSummary = hasDatabase
      ? this.safeInspectDatabaseStatus(workspaceRoot, files)
      : null;

    // Backend-only mode: done!
    if (mode === "backend" && backendStatus) {
      const now = new Date().toISOString();
      this.transition(record, "running", {
        previewUrl: null,
        port: backendStatus.port,
        pid: backendStatus.pid,
        startedAt: now,
        lastSyncedAt: now,
        error: null,
        backend: backendStatus,
        frontend: null,
        database: dbSummary,
        apiBasePath: backendStatus.url ? `${backendStatus.url}/api` : null,
      });
      this.appendLog(
        record,
        "system",
        `Backend API ready at ${backendStatus.url} (pid ${backendStatus.pid}).`,
        "backend"
      );
      return this.buildPayload(record);
    }

    // Step 2: Start frontend preview worker (with backend proxy URL if fullstack)
    try {
      const frontendStatus = await this.spawnFrontendWorker(
        record,
        workspaceRoot,
        adapterId,
        frontendRoot,
        previewToken,
        config.port ?? 0,
        backendStatus?.url ?? null,
        startupTimeoutMs,
        signal
      );

      const now = new Date().toISOString();
      this.transition(record, "running", {
        previewUrl: frontendStatus.url,
        port: frontendStatus.port,
        pid: frontendStatus.pid,
        startedAt: now,
        lastSyncedAt: now,
        error: null,
        frontend: frontendStatus,
        backend: backendStatus,
        database: dbSummary,
        apiBasePath: backendStatus ? "/api" : null,
      });
      this.appendLog(
        record,
        "system",
        backendStatus
          ? `Full-stack runtime ready: preview ${frontendStatus.url} -> /api proxied to ${backendStatus.url}.`
          : `Preview server ready at ${frontendStatus.url} (pid ${frontendStatus.pid}).`,
        "frontend"
      );
      return this.buildPayload(record);
    } catch (err) {
      // Partial startup failure: clean up backend child if it was started
      await this.terminateChild(record.child);
      record.child = null;
      if (record.backendChild) {
        record.stoppingExplicitly = true;
        await this.terminateChild(record.backendChild);
        record.backendChild = null;
        record.stoppingExplicitly = false;
      }
      const errInfo = err as { code?: RuntimeErrorCode; message?: string };
      this.failRuntime(
        record,
        errInfo.code ?? "process_crashed",
        errInfo.message ?? "Frontend preview runtime failed to start.",
        true,
        undefined,
        "frontend"
      );
      return this.buildPayload(record);
    }
  }

  private spawnBackendWorker(
    record: ManagedRuntimeRecord,
    workspaceRoot: string,
    backendEntry: string,
    config: RuntimeConfig,
    startupTimeoutMs: number,
    signal?: AbortSignal
  ): Promise<ServiceRuntimeStatus> {
    const launch = resolveWorkerLaunchSpec("backendWorker");
    const dbPath = this.dbAdapter.getDatabasePath(workspaceRoot);
    const { env, secretValues } = buildProjectBackendEnv(
      this.hostEnv,
      {
        NOVA_RUNTIME_WORKSPACE: workspaceRoot,
        NOVA_RUNTIME_BACKEND_ENTRY: backendEntry,
        NOVA_RUNTIME_PORT: String(config.backendPort ?? 0),
        NOVA_RUNTIME_RESOLVE_ROOT: this.resolveRoot,
      },
      config.envVars ?? {},
      {
        databasePath: dbPath,
        port: config.backendPort ?? 0,
      }
    );
    record.secretValues = [...new Set([...record.secretValues, ...secretValues])];

    return new Promise<ServiceRuntimeStatus>((resolve, reject) => {
      const child = this.spawnImpl(launch.command, launch.args, {
        cwd: workspaceRoot,
        env,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
      });
      record.backendChild = child;

      let settled = false;
      let stdoutBuf = "";
      let stderrBuf = "";

      const finish = (
        err: { code: RuntimeErrorCode; message: string } | null,
        status?: ServiceRuntimeStatus
      ) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutHandle);
        signal?.removeEventListener("abort", onAbort);
        if (err) reject(err);
        else if (status) resolve(status);
      };

      const onAbort = () => {
        void this.terminateChild(child);
        finish({ code: "cancelled", message: "Backend startup cancelled." });
      };

      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
      }

      const timeoutHandle = setTimeout(() => {
        void this.terminateChild(child);
        finish({
          code: "startup_timeout",
          message: `Backend runtime failed to start within ${startupTimeoutMs}ms.`,
        });
      }, startupTimeoutMs);

      const handleStdoutLine = (line: string) => {
        if (line.startsWith(READY_PREFIX)) {
          try {
            const info = JSON.parse(line.slice(READY_PREFIX.length)) as {
              port: number;
              pid?: number;
            };
            const url = `http://127.0.0.1:${info.port}`;
            const svc: ServiceRuntimeStatus = {
              state: "running",
              port: info.port,
              pid: info.pid ?? child.pid ?? null,
              url,
              healthUrl: `${url}/api/health`,
              startedAt: new Date().toISOString(),
              error: null,
              reloadCount: record.status.backend?.reloadCount ?? 0,
            };
            finish(null, svc);
            return;
          } catch {
            // fall through
          }
        }
        this.appendLog(record, "stdout", line, "backend");
      };

      const handleStderrLine = (line: string) => {
        if (line.startsWith(BOOT_ERROR_PREFIX)) {
          try {
            const errInfo = JSON.parse(line.slice(BOOT_ERROR_PREFIX.length)) as {
              code?: string;
              message?: string;
            };
            const mappedCode: RuntimeErrorCode =
              errInfo.code === "EADDRINUSE"
                ? "port_conflict"
                : errInfo.code === "STARTUP_TIMEOUT"
                ? "startup_timeout"
                : errInfo.code === "MISSING_ENTRY"
                ? "missing_entry_point"
                : "process_crashed";
            finish({
              code: mappedCode,
              message: errInfo.message ?? "Backend failed to boot.",
            });
            return;
          } catch {
            // fall through
          }
        }
        if (line.startsWith(DIAG_PREFIX)) {
          this.handleStructuredDiagLine(record, line, "backend");
          return;
        }
        this.appendLog(record, "stderr", line, "backend");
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
        if (record.backendChild === child) record.backendChild = null;
        finish({
          code: "process_crashed",
          message: `Failed to spawn backend process: ${err.message}`,
        });
      });

      child.on("exit", (exitCode, exitSignal) => {
        if (record.backendChild === child) record.backendChild = null;
        if (record.stoppingExplicitly || record.restartingBackendExplicitly) {
          return;
        }
        const reason =
          exitSignal !== null
            ? `Backend process exited unexpectedly due to signal ${exitSignal}.`
            : `Backend process exited unexpectedly with code ${exitCode ?? "unknown"}.`;
        this.appendLog(record, "system", reason, "backend");
        if (!settled) {
          finish({ code: "process_crashed", message: reason });
        } else if (
          record.status.state !== "failed" &&
          record.status.state !== "stopped"
        ) {
          record.status = {
            ...record.status,
            backend: createServiceStatus("failed", {
              error: { code: "process_crashed", message: reason, retryable: true },
            }),
            updatedAt: new Date().toISOString(),
          };
          this.appendDiagnostic(
            record,
            createRuntimeDiagnostic({
              severity: "error",
              category: "lifecycle",
              serviceType: "backend",
              message: reason,
              projectId: record.projectId,
              runtimeId: record.status.runtimeId,
              errorCode: "process_crashed",
              source: "backend",
              extraSecrets: record.secretValues,
            })
          );
          this.emit(record, { type: "status", status: record.status });
        }
      });
    });
  }

  private spawnFrontendWorker(
    record: ManagedRuntimeRecord,
    workspaceRoot: string,
    adapterId: RuntimeAdapterId,
    frontendRoot: string,
    previewToken: string,
    port: number,
    backendUrl: string | null,
    startupTimeoutMs: number,
    signal?: AbortSignal
  ): Promise<ServiceRuntimeStatus> {
    const launch = resolveWorkerLaunchSpec("previewWorker");
    const workerEnv = buildScrubbedRuntimeEnv(this.hostEnv, {
      NOVA_RUNTIME_WORKSPACE: workspaceRoot,
      NOVA_RUNTIME_PORT: String(port),
      NOVA_RUNTIME_TOKEN: previewToken,
      NOVA_RUNTIME_ADAPTER: adapterId,
      NOVA_RUNTIME_RESOLVE_ROOT: this.resolveRoot,
      NOVA_RUNTIME_FRONTEND_ROOT: frontendRoot,
      ...(backendUrl ? { NOVA_RUNTIME_BACKEND_URL: backendUrl } : {}),
    });

    return new Promise<ServiceRuntimeStatus>((resolve, reject) => {
      const child = this.spawnImpl(launch.command, launch.args, {
        cwd: workspaceRoot,
        env: workerEnv,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
      });
      record.child = child;

      let settled = false;
      let stdoutBuf = "";
      let stderrBuf = "";

      const finish = (
        err: { code: RuntimeErrorCode; message: string } | null,
        status?: ServiceRuntimeStatus
      ) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutHandle);
        signal?.removeEventListener("abort", onAbort);
        if (err) reject(err);
        else if (status) resolve(status);
      };

      const onAbort = () => {
        void this.terminateChild(child);
        finish({ code: "cancelled", message: "Runtime startup cancelled." });
      };

      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
      }

      const timeoutHandle = setTimeout(() => {
        void this.terminateChild(child);
        finish({
          code: "startup_timeout",
          message: `Runtime server failed to start within ${startupTimeoutMs}ms.`,
        });
      }, startupTimeoutMs);

      const handleStdoutLine = (line: string) => {
        if (line.startsWith(READY_PREFIX)) {
          try {
            const info = JSON.parse(line.slice(READY_PREFIX.length)) as {
              port: number;
              pid?: number;
            };
            const url = `http://127.0.0.1:${info.port}/`;
            const svc: ServiceRuntimeStatus = {
              state: "running",
              port: info.port,
              pid: info.pid ?? child.pid ?? null,
              url,
              healthUrl: `http://127.0.0.1:${info.port}/__nova_health`,
              startedAt: new Date().toISOString(),
              error: null,
              reloadCount: record.status.frontend?.reloadCount ?? 0,
            };
            finish(null, svc);
            return;
          } catch {
            // Fall through
          }
        }
        this.appendLog(record, "stdout", line, "frontend");
      };

      const handleStderrLine = (line: string) => {
        if (line.startsWith(BOOT_ERROR_PREFIX)) {
          try {
            const errInfo = JSON.parse(line.slice(BOOT_ERROR_PREFIX.length)) as {
              code?: string;
              message?: string;
            };
            const mappedCode: RuntimeErrorCode =
              errInfo.code === "EADDRINUSE" ? "port_conflict" : "process_crashed";
            finish({
              code: mappedCode,
              message: errInfo.message ?? "Preview server failed to bind.",
            });
            return;
          } catch {
            // Fall through
          }
        }
        if (line.startsWith(DIAG_PREFIX)) {
          this.handleStructuredDiagLine(record, line, "frontend");
          return;
        }
        this.appendLog(record, "stderr", line, "frontend");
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
        if (record.child === child) record.child = null;
        finish({
          code: "process_crashed",
          message: `Failed to spawn runtime process: ${err.message}`,
        });
      });

      child.on("exit", (exitCode, exitSignal) => {
        if (record.child === child) record.child = null;
        if (record.stoppingExplicitly || record.restartingFrontendExplicitly) {
          return;
        }
        const reason =
          exitSignal !== null
            ? `Runtime process exited unexpectedly due to signal ${exitSignal}.`
            : `Runtime process exited unexpectedly with code ${exitCode ?? "unknown"}.`;
        this.appendLog(record, "system", reason, "frontend");
        if (!settled) {
          finish({ code: "process_crashed", message: reason });
        } else if (
          record.status.state !== "failed" &&
          record.status.state !== "stopped"
        ) {
          this.failRuntime(record, "process_crashed", reason, true, undefined, "frontend");
        }
      });
    });
  }

  private handleStructuredDiagLine(
    record: ManagedRuntimeRecord,
    line: string,
    defaultService: RuntimeServiceType
  ): void {
    try {
      const parsed = JSON.parse(line.slice(DIAG_PREFIX.length)) as {
        severity: "error" | "warning" | "info";
        category: RuntimeDiagnostic["category"];
        serviceType?: RuntimeServiceType;
        message: string;
        filePath?: string;
        line?: number;
        column?: number;
        method?: string;
        route?: string;
        errorCode?: string;
        correlationId?: string;
        stack?: string;
        source: RuntimeDiagnostic["source"];
      };
      this.appendDiagnostic(
        record,
        createRuntimeDiagnostic({
          ...parsed,
          serviceType: parsed.serviceType ?? defaultService,
          projectId: record.projectId,
          runtimeId: record.status.runtimeId,
          workspaceRoot: record.workspaceRoot ?? undefined,
          extraSecrets: record.secretValues,
        })
      );
    } catch {
      this.appendLog(record, "stderr", line, defaultService);
    }
  }

  /**
   * Restarts either the frontend or backend service independently without
   * unnecessarily restarting the other service.
   */
  public async restartService(
    projectId: string,
    service: "frontend" | "backend",
    files: readonly RuntimeFileInput[],
    rawConfig?: unknown,
    signal?: AbortSignal
  ): Promise<RuntimeStatusPayload> {
    const record = this.getOrCreateRecord(projectId);
    if (!record.workspaceRoot || record.status.state !== "running") {
      return this.restart(projectId, files, rawConfig, signal);
    }

    const configCheck = validateRuntimeConfig(rawConfig);
    const config = configCheck.valid
      ? { ...record.lastConfig, ...configCheck.config }
      : record.lastConfig;
    record.lastConfig = config;

    // Sync latest files before restarting the target service
    this.materializer.syncFiles(record.workspaceRoot, files, []);
    const compat = detectProjectRuntime(files);

    if (service === "backend") {
      const backendEntry = compat.backendEntry ?? record.lastBackendEntry;
      if (!backendEntry) {
        this.failRuntime(
          record,
          "missing_entry_point",
          "Cannot restart backend: no backend entry point found.",
          false,
          undefined,
          "backend"
        );
        return this.buildPayload(record);
      }

      record.restartingBackendExplicitly = true;
      await this.terminateChild(record.backendChild);
      record.backendChild = null;
      record.restartingBackendExplicitly = false;

      try {
        const nextBackend = await this.spawnBackendWorker(
          record,
          record.workspaceRoot,
          backendEntry,
          config,
          config.startupTimeoutMs ?? this.defaultStartupTimeoutMs,
          signal
        );
        nextBackend.reloadCount = (record.status.backend?.reloadCount ?? 0) + 1;

        // Live-update preview proxy target without restarting frontend
        if (record.status.previewUrl && record.status.previewToken && nextBackend.url) {
          const updateUrl = new URL(
            "/__nova_internal__/set-backend",
            record.status.previewUrl
          ).toString();
          await this.fetchImpl(updateUrl, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-nova-runtime-token": record.status.previewToken,
            },
            body: JSON.stringify({ backendUrl: nextBackend.url }),
          }).catch(() => undefined);
        }

        const dbSummary = compat.hasDatabase
          ? this.safeInspectDatabaseStatus(record.workspaceRoot, files)
          : record.status.database ?? null;

        record.status = {
          ...record.status,
          backend: nextBackend,
          database: dbSummary,
          routes: discoverApiRoutes(files),
          updatedAt: new Date().toISOString(),
        };
        this.emit(record, { type: "status", status: record.status });
        this.appendLog(
          record,
          "system",
          `Backend restarted independently at ${nextBackend.url} (frontend unchanged).`,
          "backend"
        );
      } catch (err) {
        const errInfo = err as { code?: RuntimeErrorCode; message?: string };
        record.status = {
          ...record.status,
          backend: createServiceStatus("failed", {
            error: {
              code: errInfo.code ?? "process_crashed",
              message: errInfo.message ?? "Backend restart failed.",
              retryable: true,
            },
          }),
          updatedAt: new Date().toISOString(),
        };
        this.emit(record, { type: "status", status: record.status });
      }
      return this.buildPayload(record);
    }

    // Restart frontend independently while keeping backend running
    record.restartingFrontendExplicitly = true;
    await this.terminateChild(record.child);
    record.child = null;
    record.restartingFrontendExplicitly = false;

    const previewToken =
      record.status.previewToken ?? randomBytes(16).toString("hex");
    try {
      const nextFrontend = await this.spawnFrontendWorker(
        record,
        record.workspaceRoot,
        record.status.adapterId ?? compat.adapterId ?? "vite-react",
        compat.frontendRoot ?? record.lastFrontendRoot,
        previewToken,
        config.port ?? 0,
        record.status.backend?.url ?? null,
        config.startupTimeoutMs ?? this.defaultStartupTimeoutMs,
        signal
      );
      nextFrontend.reloadCount = (record.status.frontend?.reloadCount ?? 0) + 1;
      record.status = {
        ...record.status,
        previewUrl: nextFrontend.url,
        port: nextFrontend.port,
        pid: nextFrontend.pid,
        frontend: nextFrontend,
        updatedAt: new Date().toISOString(),
      };
      this.emit(record, { type: "status", status: record.status });
      this.appendLog(
        record,
        "system",
        `Frontend restarted independently at ${nextFrontend.url} (backend unchanged).`,
        "frontend"
      );
    } catch (err) {
      const errInfo = err as { code?: RuntimeErrorCode; message?: string };
      this.failRuntime(
        record,
        errInfo.code ?? "process_crashed",
        errInfo.message ?? "Frontend restart failed.",
        true,
        undefined,
        "frontend"
      );
    }

    return this.buildPayload(record);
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

    const fe = record.child;
    const be = record.backendChild;
    record.child = null;
    record.backendChild = null;
    await Promise.all([this.terminateChild(fe), this.terminateChild(be)]);

    this.materializer.cleanupProject(projectId);
    record.workspaceRoot = null;

    this.transition(record, "stopped", {
      previewUrl: null,
      previewToken: null,
      port: null,
      pid: null,
      frontend: null,
      backend: null,
      apiBasePath: null,
    });
    this.appendLog(
      record,
      "system",
      "Runtime stopped and temporary workspace cleaned up."
    );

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
      !record.workspaceRoot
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

    const touchedBackend = changedPaths.some((p) => isBackendSourcePath(p));

    if (record.status.state === "running") {
      this.transition(record, "reloading");
    }

    let reloaded = false;

    // If backend files changed and a backend is running, restart backend independently
    if (touchedBackend && record.backendChild && record.lastBackendEntry) {
      record.restartingBackendExplicitly = true;
      await this.terminateChild(record.backendChild);
      record.backendChild = null;
      record.restartingBackendExplicitly = false;
      try {
        const nextBackend = await this.spawnBackendWorker(
          record,
          record.workspaceRoot,
          record.lastBackendEntry,
          record.lastConfig,
          record.lastConfig.startupTimeoutMs ?? this.defaultStartupTimeoutMs
        );
        nextBackend.reloadCount = (record.status.backend?.reloadCount ?? 0) + 1;
        record.status.backend = nextBackend;
        if (record.status.previewUrl && record.status.previewToken && nextBackend.url) {
          const updateUrl = new URL(
            "/__nova_internal__/set-backend",
            record.status.previewUrl
          ).toString();
          await this.fetchImpl(updateUrl, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-nova-runtime-token": record.status.previewToken,
            },
            body: JSON.stringify({ backendUrl: nextBackend.url }),
          }).catch(() => undefined);
        }
        reloaded = true;
      } catch (err) {
        const errInfo = err as { code?: RuntimeErrorCode; message?: string };
        this.appendDiagnostic(
          record,
          createRuntimeDiagnostic({
            severity: "error",
            category: "server",
            serviceType: "backend",
            message: errInfo.message ?? "Backend reload failed.",
            projectId: record.projectId,
            runtimeId: record.status.runtimeId,
            source: "backend",
            extraSecrets: record.secretValues,
          })
        );
      }
    }

    // Trigger frontend reload if frontend preview is running
    if (record.status.previewUrl && record.status.previewToken) {
      try {
        const reloadUrl = new URL(
          "/__nova_reload",
          record.status.previewUrl
        ).toString();
        const res = await this.fetchImpl(reloadUrl, {
          method: "POST",
          headers: {
            "x-nova-runtime-token": record.status.previewToken,
          },
        });
        reloaded = res.ok || reloaded;
      } catch {
        // ignore
      }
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

  // ---- Phase 6 Database & Migrations ----

  private ensureWorkspace(
    record: ManagedRuntimeRecord,
    files: readonly RuntimeFileInput[]
  ): string {
    if (!record.workspaceRoot || !existsSync(record.workspaceRoot)) {
      record.workspaceRoot = this.materializer.materializeProject(
        record.projectId,
        files
      );
    } else if (files.length > 0) {
      this.materializer.syncFiles(record.workspaceRoot, files, []);
    }
    return record.workspaceRoot;
  }

  private safeInspectDatabaseStatus(
    workspaceRoot: string,
    files: readonly RuntimeFileInput[]
  ) {
    try {
      return this.dbAdapter.inspectSchema(workspaceRoot, files).status;
    } catch (err) {
      return {
        adapter: "sqlite" as const,
        connected: false,
        databaseFile: ".nova-data/app.sqlite",
        tableCount: 0,
        appliedMigrations: 0,
        pendingMigrations: 0,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  public inspectDatabase(
    projectId: string,
    files: readonly RuntimeFileInput[]
  ): DatabaseInspectionPayload {
    const record = this.getOrCreateRecord(projectId);
    const workspaceRoot = this.ensureWorkspace(record, files);
    const inspection = this.dbAdapter.inspectSchema(workspaceRoot, files);
    record.status = {
      ...record.status,
      database: inspection.status,
      updatedAt: new Date().toISOString(),
    };
    this.emit(record, { type: "status", status: record.status });
    return inspection;
  }

  public previewMigrations(
    projectId: string,
    files: readonly RuntimeFileInput[]
  ): MigrationPreview {
    const record = this.getOrCreateRecord(projectId);
    const workspaceRoot = this.ensureWorkspace(record, files);
    return this.dbAdapter.previewMigrations(workspaceRoot, files);
  }

  public applyMigrations(
    projectId: string,
    files: readonly RuntimeFileInput[],
    options: { confirmDestructive?: boolean } = {}
  ): { applied: MigrationRecord[]; inspection: DatabaseInspectionPayload } {
    const record = this.getOrCreateRecord(projectId);
    const workspaceRoot = this.ensureWorkspace(record, files);
    try {
      const result = this.dbAdapter.applyMigrations(
        workspaceRoot,
        files,
        options
      );
      record.status = {
        ...record.status,
        database: result.inspection.status,
        updatedAt: new Date().toISOString(),
      };
      this.emit(record, { type: "status", status: record.status });
      this.appendLog(
        record,
        "system",
        result.applied.length > 0
          ? `Applied ${result.applied.length} SQLite migration(s): ${result.applied.map((m) => m.name).join(", ")}`
          : "Database migrations are already up to date.",
        "database"
      );
      return result;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.appendDiagnostic(
        record,
        createRuntimeDiagnostic({
          severity: "error",
          category: "migration",
          serviceType: "database",
          message: msg,
          projectId,
          runtimeId: record.status.runtimeId,
          errorCode: "migration_error",
          source: "database",
          extraSecrets: record.secretValues,
        })
      );
      throw err;
    }
  }

  public getTableSample(
    projectId: string,
    files: readonly RuntimeFileInput[],
    tableName: string,
    limit = 25
  ): DatabaseSamplePayload {
    const record = this.getOrCreateRecord(projectId);
    const workspaceRoot = this.ensureWorkspace(record, files);
    return this.dbAdapter.getTableSample(workspaceRoot, tableName, limit);
  }

  // ---- Phase 6 Explicit Dependency Installation ----

  private listInstalledPackages(workspaceRoot: string | null): Set<string> {
    const installed = new Set<string>();
    if (!workspaceRoot) return installed;
    const nmDir = path.join(workspaceRoot, "node_modules");
    if (!existsSync(nmDir)) return installed;
    try {
      for (const entry of readdirSync(nmDir)) {
        if (entry.startsWith(".")) continue;
        if (entry.startsWith("@")) {
          const scopeDir = path.join(nmDir, entry);
          for (const scoped of readdirSync(scopeDir)) {
            installed.add(`${entry}/${scoped}`);
          }
        } else {
          installed.add(entry);
        }
      }
    } catch {
      // ignore
    }
    return installed;
  }

  public planDependencies(
    projectId: string,
    files: readonly RuntimeFileInput[]
  ): DependencyInstallPlan {
    const record = this.getOrCreateRecord(projectId);
    const installed = this.listInstalledPackages(record.workspaceRoot);
    return buildDependencyInstallPlan(projectId, files, installed);
  }

  public async installDependencies(
    projectId: string,
    files: readonly RuntimeFileInput[],
    options: {
      approved: boolean;
      packages?: Array<{ name: string; version: string }>;
      signal?: AbortSignal;
    }
  ): Promise<DependencyInstallResult> {
    const record = this.getOrCreateRecord(projectId);
    const workspaceRoot = this.ensureWorkspace(record, files);

    const plan = this.planDependencies(projectId, files);
    const targetPackages =
      options.packages && options.packages.length > 0
        ? options.packages
        : plan.packages
            .filter((p) => !p.alreadyInstalled)
            .map((p) => ({ name: p.name, version: p.version }));

    record.status = {
      ...record.status,
      dependencyInstallState: "installing",
      updatedAt: new Date().toISOString(),
    };
    this.emit(record, { type: "status", status: record.status });

    const result = await this.pkgManager.install({
      workspaceRoot,
      packages: targetPackages,
      approved: options.approved,
      signal: options.signal,
      onOutput: (chunk) => {
        for (const line of chunk.split(/\r?\n/)) {
          if (line.trim()) {
            this.appendLog(record, "stdout", line, "dependency");
          }
        }
      },
    });

    record.status = {
      ...record.status,
      dependencyInstallState: result.state,
      updatedAt: new Date().toISOString(),
    };
    this.emit(record, { type: "status", status: record.status });

    if (result.state === "failed" && result.error) {
      this.appendDiagnostic(
        record,
        createRuntimeDiagnostic({
          severity: "error",
          category: "dependency",
          serviceType: "dependency",
          message: result.error,
          filePath: "package.json",
          projectId,
          runtimeId: record.status.runtimeId,
          errorCode: "dependency_install_failed",
          source: "dependency",
          extraSecrets: record.secretValues,
        })
      );
    }

    return result;
  }

  // ---- Phase 6 Real API Endpoint Tester ----

  public async testApiEndpoint(input: ApiTestRequest): Promise<ApiTestResponse> {
    const record = this.getOrCreateRecord(input.projectId);
    const baseUrl =
      input.viaProxy !== false && record.status.previewUrl
        ? record.status.previewUrl
        : record.status.backend?.url;

    if (!baseUrl) {
      throw new Error(
        "No running backend or full-stack preview runtime found for this project."
      );
    }

    const cleanPath = input.path.startsWith("/") ? input.path : `/${input.path}`;
    if (cleanPath.includes("..") || cleanPath.includes("\0")) {
      throw new WorkspaceSecurityError("Invalid API test path.");
    }

    const targetUrl = new URL(cleanPath, baseUrl);
    if (
      targetUrl.hostname !== "127.0.0.1" &&
      targetUrl.hostname !== "localhost"
    ) {
      throw new WorkspaceSecurityError("API tester only targets loopback runtimes.");
    }

    const correlationId = randomUUID();
    const start = Date.now();
    const headers: Record<string, string> = {
      "x-correlation-id": correlationId,
    };
    if (input.headers) {
      for (const [k, v] of Object.entries(input.headers)) {
        const lower = k.toLowerCase();
        if (lower.startsWith("x-nova-") || lower === "host") continue;
        headers[k] = v;
      }
    }
    if (input.body && !headers["Content-Type"] && !headers["content-type"]) {
      headers["Content-Type"] = "application/json";
    }

    const payloadBuf =
      input.method !== "GET" && input.body !== undefined
        ? Buffer.from(input.body, "utf8")
        : null;
    if (payloadBuf) {
      headers["Content-Length"] = String(payloadBuf.length);
    }

    return await new Promise<ApiTestResponse>((resolve, reject) => {
      const req = http.request(
        {
          protocol: targetUrl.protocol,
          hostname: targetUrl.hostname,
          port: Number(targetUrl.port),
          method: input.method,
          path: `${targetUrl.pathname}${targetUrl.search}`,
          headers,
          timeout: 10_000,
        },
        (res) => {
          const chunks: Buffer[] = [];
          let total = 0;
          res.on("data", (chunk: Buffer) => {
            if (total < 128_000) {
              chunks.push(chunk);
              total += chunk.length;
            }
          });
          res.on("end", () => {
            const status = res.statusCode ?? 500;
            const text = Buffer.concat(chunks).toString("utf8");
            const respHeaders: Record<string, string> = {};
            for (const [key, val] of Object.entries(res.headers)) {
              if (key.toLowerCase() === "set-cookie" || val === undefined) continue;
              const strVal = Array.isArray(val) ? val.join(", ") : val;
              respHeaders[key] = redactRuntimeText(strVal, record.secretValues);
            }
            resolve({
              ok: status >= 200 && status < 300,
              status,
              statusText: res.statusMessage ?? "",
              headers: respHeaders,
              body: redactRuntimeText(text, record.secretValues).slice(0, 64_000),
              durationMs: Date.now() - start,
              targetUrl: targetUrl.toString(),
              correlationId,
            });
          });
        }
      );
      req.on("timeout", () => req.destroy(new Error("API test timed out after 10s.")));
      req.on("error", (err) => reject(err));
      if (payloadBuf) req.write(payloadBuf);
      req.end();
    });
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
