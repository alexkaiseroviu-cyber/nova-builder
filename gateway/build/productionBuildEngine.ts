import { type ChildProcess, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  BuildArtifactEntry,
  BuildHistoryResponse,
  BuildValidationResult,
  ProductionBuildRecord,
  ProductionBuildTarget,
  StartBuildRequest,
} from "../../src/core/build/contracts.js";
import { detectProjectRuntime } from "../../src/core/runtime/compatibility.js";
import type {
  RuntimeDiagnostic,
  RuntimeFileInput,
  RuntimeLogEntry,
} from "../../src/core/runtime/contracts.js";
import { redactSecrets } from "../env.js";
import { buildScrubbedRuntimeEnv } from "../runtime/envScrubber.js";
import { WorkspaceMaterializer } from "../runtime/workspaceMaterializer.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MAX_HISTORY_PER_PROJECT = 20;
const BUILD_TIMEOUT_MS = 120_000;
/** Exit code conventionally used for a process terminated by SIGTERM (128 + 15). */
const CANCELLED_BEFORE_SPAWN_EXIT_CODE = 143;

interface ActiveBuildHandle {
  record: ProductionBuildRecord;
  child: ChildProcess | null;
  cancelled: boolean;
  artifactDir: string;
}

function resolveBuildWorkerCommand(): { command: string; args: string[] } {
  const jsWorker = path.join(__dirname, "buildWorker.js");
  if (existsSync(jsWorker)) {
    return { command: process.execPath, args: [jsWorker] };
  }
  const tsWorker = path.join(__dirname, "buildWorker.ts");
  const tsxBin = path.resolve(process.cwd(), "node_modules", "tsx", "dist", "cli.mjs");
  if (existsSync(tsxBin)) {
    return { command: process.execPath, args: [tsxBin, tsWorker] };
  }
  return { command: process.execPath, args: ["--import", "tsx", tsWorker] };
}

function collectArtifacts(
  artifactDir: string,
  baseTarget: "frontend" | "backend"
): BuildArtifactEntry[] {
  const root = path.join(artifactDir, baseTarget);
  if (!existsSync(root)) return [];
  const out: BuildArtifactEntry[] = [];

  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) {
        walk(full);
      } else if (st.isFile()) {
        const bytes = readFileSync(full);
        const sha256 = createHash("sha256").update(bytes).digest("hex");
        out.push({
          relativePath: path.relative(artifactDir, full).replace(/\\/g, "/"),
          sizeBytes: st.size,
          sha256,
          target: baseTarget,
        });
      }
    }
  };
  walk(root);
  return out.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
}

export function validateProjectForBuild(
  files: readonly RuntimeFileInput[],
  target: ProductionBuildTarget
): BuildValidationResult {
  const compat = detectProjectRuntime(files);
  const issues: string[] = [];
  const warnings: string[] = [...compat.warnings];
  const supportedTargets: ProductionBuildTarget[] = [];

  if (compat.adapterId === "vite-react" || compat.adapterId === "static-web") {
    supportedTargets.push("frontend");
  } else if (compat.adapterId === "node-api") {
    supportedTargets.push("backend");
  } else if (compat.adapterId === "fullstack-react-node") {
    supportedTargets.push("frontend", "backend", "fullstack");
  }

  if (!compat.supported) {
    issues.push(
      compat.issues.join(" ") ||
        "Project type is not supported for production builds."
    );
  } else if (!supportedTargets.includes(target)) {
    issues.push(
      `Build target "${target}" is not supported for detected project type "${compat.adapterId ?? "unknown"}". Supported: ${supportedTargets.join(", ")}.`
    );
  }

  const pkgFile = files.find((f) => f.path === "package.json");
  if (pkgFile) {
    try {
      const parsed = JSON.parse(pkgFile.content) as Record<string, unknown>;
      if (!parsed || typeof parsed !== "object") {
        issues.push("package.json must be a JSON object.");
      }
    } catch (err) {
      issues.push(
        `Malformed package.json: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  } else if (compat.adapterId !== "static-web") {
    warnings.push("No package.json found; using NOVA default toolchain resolution.");
  }

  return {
    valid: issues.length === 0,
    runtimeKind: compat.adapterId,
    supportedTargets,
    issues,
    warnings,
  };
}

export class ProductionBuildEngine {
  private readonly materializer: WorkspaceMaterializer;
  private readonly artifactsRoot: string;
  private readonly activeBuilds = new Map<string, ActiveBuildHandle>();
  private readonly history = new Map<string, ProductionBuildRecord[]>();

  constructor(options?: { workspacesRoot?: string; artifactsRoot?: string }) {
    this.materializer = new WorkspaceMaterializer(
      options?.workspacesRoot ??
        path.join(tmpdir(), `nova-builder-build-ws-${process.pid}`)
    );
    this.artifactsRoot =
      options?.artifactsRoot ??
      path.join(tmpdir(), `nova-builder-artifacts-${process.pid}`);
    mkdirSync(this.artifactsRoot, { recursive: true, mode: 0o700 });
  }

  public getArtifactsRoot(): string {
    return this.artifactsRoot;
  }

  public getHistory(projectId: string): BuildHistoryResponse {
    const active = this.activeBuilds.get(projectId)?.record ?? null;
    const list = this.history.get(projectId) ?? [];
    return {
      projectId,
      activeBuild: active,
      history: list,
    };
  }

  private pushHistory(projectId: string, record: ProductionBuildRecord): void {
    const list = this.history.get(projectId) ?? [];
    list.unshift(record);
    if (list.length > MAX_HISTORY_PER_PROJECT) {
      const evicted = list.splice(MAX_HISTORY_PER_PROJECT);
      this.removeEvictedArtifactDirs(evicted, list);
    }
    this.history.set(projectId, list);
  }

  /**
   * Deletes artifact directories of history records trimmed past the cap,
   * unless a retained record (any project) or an active build still uses them.
   * Only directories inside this engine's artifacts root are ever removed.
   */
  private removeEvictedArtifactDirs(
    evicted: readonly ProductionBuildRecord[],
    retainedForProject: readonly ProductionBuildRecord[]
  ): void {
    const stillReferenced = new Set<string>();
    for (const record of retainedForProject) {
      if (record.artifactDir) stillReferenced.add(path.resolve(record.artifactDir));
    }
    for (const records of this.history.values()) {
      for (const record of records) {
        if (record.artifactDir) stillReferenced.add(path.resolve(record.artifactDir));
      }
    }
    for (const handle of this.activeBuilds.values()) {
      stillReferenced.add(path.resolve(handle.artifactDir));
    }

    const rootPrefix = path.resolve(this.artifactsRoot) + path.sep;
    for (const record of evicted) {
      if (!record.artifactDir) continue;
      const dir = path.resolve(record.artifactDir);
      if (!dir.startsWith(rootPrefix) || stillReferenced.has(dir)) continue;
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup; history trimming must never fail a build.
      }
      record.artifactDir = null;
    }
  }

  public cancelBuild(projectId: string): ProductionBuildRecord | null {
    const handle = this.activeBuilds.get(projectId);
    if (!handle) return null;
    handle.cancelled = true;
    handle.record.state = "cancelled";
    handle.record.errorSummary = "Build cancelled by user.";
    handle.record.logs.push({
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      stream: "system",
      message: "Build cancellation requested; terminating worker process.",
    });
    if (handle.child && !handle.child.killed) {
      handle.child.kill("SIGTERM");
      setTimeout(() => {
        if (handle.child && !handle.child.killed) {
          handle.child.kill("SIGKILL");
        }
      }, 1500).unref();
    }
    return handle.record;
  }

  public async runBuild(
    request: StartBuildRequest
  ): Promise<ProductionBuildRecord> {
    if (this.activeBuilds.has(request.projectId)) {
      throw new Error("A production build is already running for this project.");
    }

    const startedAt = new Date().toISOString();
    const startMs = Date.now();
    const buildId = `build-${Date.now()}-${randomUUID().slice(0, 8)}`;
    const compat = detectProjectRuntime(request.files);
    const validation = validateProjectForBuild(
      request.files,
      request.config.target
    );

    const record: ProductionBuildRecord = {
      buildId,
      projectId: request.projectId,
      projectName: request.projectName,
      runtimeKind: compat.adapterId,
      target: request.config.target,
      state: "preparing",
      startedAt,
      completedAt: null,
      durationMs: 0,
      exitCode: null,
      artifactDir: null,
      artifacts: [],
      totalArtifactBytes: 0,
      logs: [],
      diagnostics: [],
      errorSummary: null,
    };

    const appendLog = (stream: RuntimeLogEntry["stream"], message: string) => {
      record.logs.push({
        id: randomUUID(),
        timestamp: new Date().toISOString(),
        stream,
        message: redactSecrets(message),
      });
    };

    if (!validation.valid) {
      record.state = "failed";
      record.completedAt = new Date().toISOString();
      record.durationMs = Date.now() - startMs;
      record.exitCode = 1;
      record.errorSummary = validation.issues.join(" ");
      for (const issue of validation.issues) {
        record.diagnostics.push({
          id: randomUUID(),
          timestamp: new Date().toISOString(),
          severity: "error",
          category: "build",
          source: "lifecycle",
          projectId: request.projectId,
          runtimeId: buildId,
          message: redactSecrets(issue),
        });
      }
      appendLog("system", record.errorSummary);
      this.pushHistory(request.projectId, record);
      return record;
    }

    const safeProjId = request.projectId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48);
    const artifactDir = path.join(this.artifactsRoot, safeProjId, buildId);
    if (existsSync(artifactDir)) {
      throw new Error(`Artifact directory collision for build ${buildId}.`);
    }
    mkdirSync(artifactDir, { recursive: true, mode: 0o700 });

    const handle: ActiveBuildHandle = {
      record,
      child: null,
      cancelled: false,
      artifactDir,
    };
    this.activeBuilds.set(request.projectId, handle);

    let projectRoot = "";
    try {
      appendLog(
        "system",
        `Preparing isolated build workspace for ${request.projectName} (${request.config.target})...`
      );
      projectRoot = this.materializer.materializeProject(
        `${request.projectId}-${buildId}`,
        request.files
      );

      const safePublicEnv: Record<string, string> = {};
      for (const [k, v] of Object.entries(request.config.publicEnv ?? {})) {
        if (k.startsWith("VITE_") || k.startsWith("PUBLIC_")) {
          safePublicEnv[k] = v;
        }
      }

      // Resolve frontend TSX/JS entry from index.html or standard paths
      const feRoot = compat.frontendRoot ?? "";
      const feCandidates = [
        feRoot ? `${feRoot}/src/main.tsx` : "src/main.tsx",
        feRoot ? `${feRoot}/src/main.ts` : "src/main.ts",
        feRoot ? `${feRoot}/src/main.jsx` : "src/main.jsx",
        feRoot ? `${feRoot}/src/index.tsx` : "src/index.tsx",
      ];
      const detectedFrontendEntry =
        feCandidates.find((p) => request.files.some((f) => f.path === p)) ??
        (compat.adapterId !== "node-api" ? compat.entryPoint ?? undefined : undefined);

      const workerPayload = {
        projectRoot,
        artifactDir,
        target: request.config.target,
        runtimeKind: compat.adapterId ?? "unknown",
        frontendRoot: compat.frontendRoot ?? undefined,
        frontendEntry:
          detectedFrontendEntry && !detectedFrontendEntry.endsWith(".html")
            ? detectedFrontendEntry
            : undefined,
        backendEntry: compat.backendEntry ?? undefined,
        minify: request.config.minify ?? true,
        sourcemap: request.config.sourcemap ?? true,
        nodeEnv: request.config.nodeEnv ?? "production",
        publicEnv: safePublicEnv,
      };

      const env = buildScrubbedRuntimeEnv(process.env, {
        NOVA_RUNTIME_BUILD_PAYLOAD: JSON.stringify(workerPayload),
      });
      env.NODE_ENV = workerPayload.nodeEnv;

      const { command, args } = resolveBuildWorkerCommand();
      record.state = "building";

      // If cancelled while preparing the workspace, skip spawning a worker that
      // would only be torn down again; the cancelled branch below cleans up.
      const exitCode = handle.cancelled
        ? CANCELLED_BEFORE_SPAWN_EXIT_CODE
        : await new Promise<number>((resolvePromise) => {
        const child = spawn(command, args, {
          cwd: process.cwd(),
          env,
          shell: false,
          stdio: ["ignore", "pipe", "pipe"],
        });
        handle.child = child;

        const timer = setTimeout(() => {
          appendLog("system", `Build timed out after ${BUILD_TIMEOUT_MS / 1000}s.`);
          child.kill("SIGTERM");
          setTimeout(() => child.kill("SIGKILL"), 1500).unref();
        }, BUILD_TIMEOUT_MS);

        let stdoutBuf = "";
        child.stdout?.on("data", (chunk: Buffer) => {
          stdoutBuf += chunk.toString("utf8");
          const lines = stdoutBuf.split("\n");
          stdoutBuf = lines.pop() ?? "";
          for (const line of lines) {
            if (line.startsWith("__NOVA_BUILD_EVENT__")) {
              try {
                const evt = JSON.parse(line.slice("__NOVA_BUILD_EVENT__".length)) as Record<
                  string,
                  unknown
                >;
                if (evt.type === "log") {
                  appendLog("stdout", String(evt.message ?? ""));
                } else if (evt.type === "diagnostic") {
                  const diag: RuntimeDiagnostic = {
                    id: randomUUID(),
                    timestamp: new Date().toISOString(),
                    severity: evt.severity === "warning" ? "warning" : "error",
                    category: "build",
                    source: "compiler",
                    projectId: request.projectId,
                    runtimeId: buildId,
                    message: redactSecrets(String(evt.message ?? "Build error")),
                    filePath: typeof evt.filePath === "string" ? evt.filePath : undefined,
                    line: typeof evt.line === "number" ? evt.line : undefined,
                    column: typeof evt.column === "number" ? evt.column : undefined,
                  };
                  record.diagnostics.push(diag);
                }
              } catch {
                appendLog("stdout", line);
              }
            } else if (line.trim()) {
              appendLog("stdout", line);
            }
          }
        });

        child.stderr?.on("data", (chunk: Buffer) => {
          const text = chunk.toString("utf8").trim();
          if (text) {
            appendLog("stderr", text);
          }
        });

        child.on("close", (code) => {
          clearTimeout(timer);
          resolvePromise(code ?? 1);
        });

        child.on("error", (err) => {
          clearTimeout(timer);
          appendLog("stderr", err.message);
          resolvePromise(1);
        });
      });

      record.exitCode = exitCode;
      record.durationMs = Date.now() - startMs;
      record.completedAt = new Date().toISOString();

      if (handle.cancelled) {
        record.state = "cancelled";
        rmSync(artifactDir, { recursive: true, force: true });
        record.artifactDir = null;
      } else if (exitCode === 0) {
        record.state = "succeeded";
        record.artifactDir = artifactDir;
        const feArtifacts = collectArtifacts(artifactDir, "frontend");
        const beArtifacts = collectArtifacts(artifactDir, "backend");
        record.artifacts = [...feArtifacts, ...beArtifacts];
        record.totalArtifactBytes = record.artifacts.reduce(
          (sum, a) => sum + a.sizeBytes,
          0
        );
        appendLog(
          "system",
          `Production build succeeded: ${record.artifacts.length} artifacts (${record.totalArtifactBytes} bytes) in ${record.durationMs}ms.`
        );
      } else {
        record.state = "failed";
        record.errorSummary =
          record.diagnostics.find((d) => d.severity === "error")?.message ??
          `Build worker exited with code ${exitCode}.`;
        rmSync(artifactDir, { recursive: true, force: true });
        record.artifactDir = null;
      }
    } catch (err) {
      record.state = handle.cancelled ? "cancelled" : "failed";
      record.exitCode = 1;
      record.durationMs = Date.now() - startMs;
      record.completedAt = new Date().toISOString();
      record.errorSummary = redactSecrets(
        err instanceof Error ? err.message : String(err)
      );
      appendLog("system", record.errorSummary);
      rmSync(artifactDir, { recursive: true, force: true });
      record.artifactDir = null;
    } finally {
      this.activeBuilds.delete(request.projectId);
      if (projectRoot) {
        rmSync(projectRoot, { recursive: true, force: true });
      }
      this.pushHistory(request.projectId, record);
    }

    return record;
  }

  public disposeAll(): void {
    for (const projectId of this.activeBuilds.keys()) {
      this.cancelBuild(projectId);
    }
    rmSync(this.artifactsRoot, { recursive: true, force: true });
    rmSync(this.materializer.baseRoot, { recursive: true, force: true });
  }
}
