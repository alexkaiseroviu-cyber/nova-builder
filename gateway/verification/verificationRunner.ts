import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  createNormalizedDiagnostic,
  groupAndDeduplicateDiagnostics,
  parseEslintOutput,
  parseGenericToolOutput,
  parseTestRunnerOutput,
  parseTypeScriptOutput,
} from "../../src/core/debugging/diagnosticsEngine.js";
import type {
  DetectedVerificationCheck,
  NormalizedDiagnostic,
  VerificationActiveStatus,
  VerificationCheckResult,
  VerificationOverallStatus,
  VerificationRunRequest,
  VerificationRunSummary,
} from "../../src/core/debugging/contracts.js";
import { redactSecrets } from "../env.js";
import { buildScrubbedRuntimeEnv } from "../runtime/envScrubber.js";
import { WorkspaceMaterializer } from "../runtime/workspaceMaterializer.js";
import {
  detectVerificationChecks,
  findMigrationFiles,
  findTestFiles,
  resolveHostToolBins,
  selectRelevantChecks,
  type ProjectFileEntry,
  type ToolAvailability,
} from "./checkDetector.js";

const MAX_STREAM_BYTES = 256 * 1024;
const MAX_HISTORY_PER_PROJECT = 20;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 180_000;

interface ActiveRunEntry {
  runId: string;
  projectId: string;
  startedAt: string;
  controller: AbortController;
  currentCheckId: string | null;
  completedChecks: number;
  totalChecks: number;
  activeChildren: Set<ChildProcess>;
}

export interface VerificationRunnerOptions {
  workspaceBaseRoot?: string;
  repoRoot?: string;
  hostEnv?: Record<string, string | undefined>;
  tools?: ToolAvailability;
}

interface SpawnOutcome {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  canceled: boolean;
  durationMs: number;
}

function killProcessTree(child: ChildProcess): void {
  if (!child.pid) return;
  try {
    // Kill entire process group if detached on POSIX
    process.kill(-child.pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      // already exited
    }
  }
  setTimeout(() => {
    try {
      if (child.pid) process.kill(-child.pid, "SIGKILL");
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        // already exited
      }
    }
  }, 500).unref();
}

export class VerificationRunner {
  private readonly materializer: WorkspaceMaterializer;
  private readonly tools: ToolAvailability;
  private readonly hostEnv: Record<string, string | undefined>;
  private readonly activeRuns = new Map<string, ActiveRunEntry>();
  private readonly historyByProject = new Map<string, VerificationRunSummary[]>();

  constructor(options: VerificationRunnerOptions = {}) {
    const baseRoot =
      options.workspaceBaseRoot ??
      path.join(tmpdir(), `nova-builder-verify-${process.pid}`);
    mkdirSync(baseRoot, { recursive: true, mode: 0o700 });
    this.materializer = new WorkspaceMaterializer(baseRoot);
    this.tools = options.tools ?? resolveHostToolBins(options.repoRoot);
    this.hostEnv = options.hostEnv ?? process.env;
  }

  public detectChecks(files: readonly ProjectFileEntry[]): DetectedVerificationCheck[] {
    return detectVerificationChecks(files, this.tools);
  }

  public getStatus(projectId: string): VerificationActiveStatus {
    const active = this.activeRuns.get(projectId);
    if (!active) {
      return {
        running: false,
        runId: null,
        projectId,
        startedAt: null,
        currentCheckId: null,
        completedChecks: 0,
        totalChecks: 0,
      };
    }
    return {
      running: true,
      runId: active.runId,
      projectId: active.projectId,
      startedAt: active.startedAt,
      currentCheckId: active.currentCheckId,
      completedChecks: active.completedChecks,
      totalChecks: active.totalChecks,
    };
  }

  public getHistory(projectId: string): VerificationRunSummary[] {
    return [...(this.historyByProject.get(projectId) ?? [])];
  }

  public cancelRun(projectId: string, runId?: string): boolean {
    const active = this.activeRuns.get(projectId);
    if (!active) return false;
    if (runId && active.runId !== runId) return false;
    active.controller.abort();
    for (const child of active.activeChildren) {
      killProcessTree(child);
    }
    return true;
  }

  public disposeAll(): void {
    for (const active of this.activeRuns.values()) {
      active.controller.abort();
      for (const child of active.activeChildren) {
        killProcessTree(child);
      }
    }
    this.activeRuns.clear();
    try {
      rmSync(this.materializer.baseRoot, { recursive: true, force: true });
    } catch {
      // ignore cleanup error on exit
    }
  }

  private recordHistory(projectId: string, summary: VerificationRunSummary): void {
    const existing = this.historyByProject.get(projectId) ?? [];
    existing.unshift(summary);
    if (existing.length > MAX_HISTORY_PER_PROJECT) {
      existing.length = MAX_HISTORY_PER_PROJECT;
    }
    this.historyByProject.set(projectId, existing);
  }

  private spawnIsolated(
    executable: string,
    args: string[],
    cwd: string,
    timeoutMs: number,
    activeRun: ActiveRunEntry,
    externalSignal?: AbortSignal
  ): Promise<SpawnOutcome> {
    const startMs = Date.now();
    const clampedTimeout = Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, timeoutMs));
    const env = buildScrubbedRuntimeEnv(this.hostEnv, {
      NOVA_RUNTIME_MODE: "verification",
    });
    env.CI = "true";
    env.FORCE_COLOR = "0";

    return new Promise((resolve) => {
      if (activeRun.controller.signal.aborted || externalSignal?.aborted) {
        resolve({
          exitCode: null,
          stdout: "",
          stderr: "",
          timedOut: false,
          canceled: true,
          durationMs: 0,
        });
        return;
      }

      const child = spawn(executable, args, {
        cwd,
        env,
        shell: false,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
      });

      activeRun.activeChildren.add(child);

      let stdout = "";
      let stderr = "";
      let stdoutTruncated = false;
      let stderrTruncated = false;
      let timedOut = false;
      let canceled = false;
      let settled = false;

      const finish = (exitCode: number | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        activeRun.controller.signal.removeEventListener("abort", onAbort);
        externalSignal?.removeEventListener("abort", onAbort);
        activeRun.activeChildren.delete(child);

        const safeStdout = redactSecrets(
          stdoutTruncated ? `${stdout}\n... [stdout truncated]` : stdout,
          this.hostEnv
        );
        const safeStderr = redactSecrets(
          stderrTruncated ? `${stderr}\n... [stderr truncated]` : stderr,
          this.hostEnv
        );

        resolve({
          exitCode,
          stdout: safeStdout,
          stderr: safeStderr,
          timedOut,
          canceled,
          durationMs: Date.now() - startMs,
        });
      };

      const onAbort = () => {
        canceled = true;
        killProcessTree(child);
      };

      activeRun.controller.signal.addEventListener("abort", onAbort, { once: true });
      externalSignal?.addEventListener("abort", onAbort, { once: true });

      const timer = setTimeout(() => {
        timedOut = true;
        killProcessTree(child);
      }, clampedTimeout);

      child.stdout?.on("data", (chunk: Buffer) => {
        if (stdout.length < MAX_STREAM_BYTES) {
          stdout += chunk.toString("utf8");
          if (stdout.length >= MAX_STREAM_BYTES) {
            stdout = stdout.slice(0, MAX_STREAM_BYTES);
            stdoutTruncated = true;
          }
        }
      });

      child.stderr?.on("data", (chunk: Buffer) => {
        if (stderr.length < MAX_STREAM_BYTES) {
          stderr += chunk.toString("utf8");
          if (stderr.length >= MAX_STREAM_BYTES) {
            stderr = stderr.slice(0, MAX_STREAM_BYTES);
            stderrTruncated = true;
          }
        }
      });

      child.on("error", (err) => {
        stderr += `\nProcess spawn error: ${err.message}`;
        finish(1);
      });

      child.on("close", (code) => {
        finish(code);
      });
    });
  }

  private runDbMigrationCheck(
    check: DetectedVerificationCheck,
    files: readonly ProjectFileEntry[]
  ): VerificationCheckResult {
    const startedAt = new Date().toISOString();
    const startMs = Date.now();
    const migrationFiles = findMigrationFiles(files);
    const diagnostics: NormalizedDiagnostic[] = [];
    const logs: string[] = [];

    const db = new DatabaseSync(":memory:");
    try {
      for (const migPath of migrationFiles) {
        const entry = files.find((f) => f.path === migPath);
        if (!entry) continue;
        try {
          db.exec(entry.content);
          logs.push(`OK: ${migPath}`);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          logs.push(`FAIL: ${migPath} — ${msg}`);
          diagnostics.push(
            createNormalizedDiagnostic(
              {
                severity: "error",
                category: "migration",
                message: `Migration ${migPath} failed: ${msg}`,
                file: migPath,
                line: 1,
                source: "database",
                checkId: check.id,
              },
              files
            )
          );
        }
      }
    } finally {
      db.close();
    }

    const finishedAt = new Date().toISOString();
    const passed = diagnostics.length === 0;
    return {
      checkId: check.id,
      kind: check.kind,
      label: check.label,
      status: passed ? "passed" : "failed",
      exitCode: passed ? 0 : 1,
      durationMs: Date.now() - startMs,
      summary: passed
        ? `Validated ${migrationFiles.length} SQL migration file(s) cleanly.`
        : `${diagnostics.length} SQL migration error(s) detected.`,
      stdout: redactSecrets(logs.join("\n"), this.hostEnv),
      stderr: passed ? "" : redactSecrets(diagnostics.map((d) => d.message).join("\n"), this.hostEnv),
      diagnostics,
      startedAt,
      finishedAt,
    };
  }

  private async executeSingleCheck(
    check: DetectedVerificationCheck,
    projectRoot: string,
    files: readonly ProjectFileEntry[],
    timeoutMs: number,
    activeRun: ActiveRunEntry,
    externalSignal?: AbortSignal
  ): Promise<VerificationCheckResult> {
    if (check.kind === "db_migration") {
      return this.runDbMigrationCheck(check, files);
    }

    const startedAt = new Date().toISOString();
    const executable = process.execPath;
    let args: string[] = [];

    if (check.kind === "typecheck") {
      if (!this.tools.tscBin) {
        return {
          checkId: check.id,
          kind: check.kind,
          label: check.label,
          status: "unverified",
          exitCode: null,
          durationMs: 0,
          summary: "TypeScript compiler (tsc) unavailable on host.",
          stdout: "",
          stderr: "",
          diagnostics: [],
          startedAt,
          finishedAt: new Date().toISOString(),
        };
      }
      const hasTsConfig = existsSync(path.join(projectRoot, "tsconfig.json"));
      args = hasTsConfig
        ? [this.tools.tscBin, "--noEmit", "--pretty", "false", "-p", "tsconfig.json"]
        : [
            this.tools.tscBin,
            "--noEmit",
            "--pretty",
            "false",
            "--target",
            "ES2022",
            "--module",
            "ESNext",
            "--moduleResolution",
            "Bundler",
            "--jsx",
            "react-jsx",
            "--skipLibCheck",
            ...files.filter((f) => /\.(?:ts|tsx)$/.test(f.path)).map((f) => f.path),
          ];
    } else if (check.kind === "lint") {
      if (!this.tools.eslintBin) {
        return {
          checkId: check.id,
          kind: check.kind,
          label: check.label,
          status: "unverified",
          exitCode: null,
          durationMs: 0,
          summary: "ESLint unavailable on host.",
          stdout: "",
          stderr: "",
          diagnostics: [],
          startedAt,
          finishedAt: new Date().toISOString(),
        };
      }
      args = [this.tools.eslintBin, "."];
    } else if (check.kind === "test") {
      const testFiles = findTestFiles(files);
      const nodeFiles = testFiles.filter((p) => /\.(?:js|mjs|cjs)$/.test(p));
      const useVitest =
        check.commandPreview.includes("vitest") && Boolean(this.tools.vitestBin);
      if (useVitest && this.tools.vitestBin) {
        args = [this.tools.vitestBin, "run", "--reporter=json"];
      } else if (nodeFiles.length > 0) {
        args = ["--test", "--test-reporter=tap", ...nodeFiles];
      } else {
        return {
          checkId: check.id,
          kind: check.kind,
          label: check.label,
          status: "skipped",
          exitCode: null,
          durationMs: 0,
          summary: "No runnable test files matched.",
          stdout: "",
          stderr: "",
          diagnostics: [],
          startedAt,
          finishedAt: new Date().toISOString(),
        };
      }
    } else if (check.kind === "runtime_startup") {
      const jsEntries = files
        .map((f) => f.path)
        .filter((p) => /^(?:server|backend|src)\/.*\.(?:js|mjs|cjs)$/.test(p));
      if (jsEntries.length === 0) {
        return {
          checkId: check.id,
          kind: check.kind,
          label: check.label,
          status: "skipped",
          exitCode: null,
          durationMs: 0,
          summary: "No Node JS entry files to syntax-check.",
          stdout: "",
          stderr: "",
          diagnostics: [],
          startedAt,
          finishedAt: new Date().toISOString(),
        };
      }
      args = ["--check", jsEntries[0]!];
    } else if (check.kind === "build") {
      if (!this.tools.viteBin) {
        return {
          checkId: check.id,
          kind: check.kind,
          label: check.label,
          status: "unverified",
          exitCode: null,
          durationMs: 0,
          summary: "Vite binary unavailable on host.",
          stdout: "",
          stderr: "",
          diagnostics: [],
          startedAt,
          finishedAt: new Date().toISOString(),
        };
      }
      args = [this.tools.viteBin, "build"];
    } else {
      return {
        checkId: check.id,
        kind: check.kind,
        label: check.label,
        status: "unverified",
        exitCode: null,
        durationMs: 0,
        summary: `Unsupported check kind "${check.kind}".`,
        stdout: "",
        stderr: "",
        diagnostics: [],
        startedAt,
        finishedAt: new Date().toISOString(),
      };
    }

    const outcome = await this.spawnIsolated(
      executable,
      args,
      projectRoot,
      timeoutMs,
      activeRun,
      externalSignal
    );

    const finishedAt = new Date().toISOString();
    const combined = [outcome.stdout, outcome.stderr].filter(Boolean).join("\n");

    if (outcome.canceled) {
      return {
        checkId: check.id,
        kind: check.kind,
        label: check.label,
        status: "canceled",
        exitCode: outcome.exitCode,
        durationMs: outcome.durationMs,
        summary: "Verification check was canceled.",
        stdout: outcome.stdout,
        stderr: outcome.stderr,
        diagnostics: [],
        startedAt,
        finishedAt,
      };
    }

    if (outcome.timedOut) {
      const diag = createNormalizedDiagnostic(
        {
          severity: "error",
          category: check.kind === "test" ? "test" : "runtime",
          message: `Check "${check.label}" timed out after ${timeoutMs}ms.`,
          source: check.kind === "test" ? "node_test" : "runtime",
          checkId: check.id,
        },
        files,
        projectRoot
      );
      return {
        checkId: check.id,
        kind: check.kind,
        label: check.label,
        status: "timed_out",
        exitCode: outcome.exitCode,
        durationMs: outcome.durationMs,
        summary: `Timed out after ${timeoutMs}ms.`,
        stdout: outcome.stdout,
        stderr: outcome.stderr,
        diagnostics: [diag],
        startedAt,
        finishedAt,
      };
    }

    let diagnostics: NormalizedDiagnostic[] = [];
    let testSummary;

    if (check.kind === "typecheck") {
      diagnostics = parseTypeScriptOutput(combined, files, projectRoot, check.id);
    } else if (check.kind === "lint") {
      diagnostics = parseEslintOutput(combined, files, projectRoot, check.id);
    } else if (check.kind === "test") {
      const runner = check.commandPreview.includes("vitest") ? "vitest" : "node_test";
      const parsed = parseTestRunnerOutput(combined, runner, files, projectRoot, check.id);
      diagnostics = parsed.diagnostics;
      testSummary = parsed.summary;
    }

    if (outcome.exitCode !== 0 && diagnostics.length === 0) {
      diagnostics = parseGenericToolOutput(
        combined || `Check exited with code ${outcome.exitCode}`,
        {
          defaultCategory:
            check.kind === "typecheck"
              ? "typescript"
              : check.kind === "lint"
                ? "lint"
                : check.kind === "test"
                  ? "test"
                  : check.kind === "build"
                    ? "build"
                    : "runtime",
          defaultSource:
            check.kind === "typecheck"
              ? "tsc"
              : check.kind === "lint"
                ? "eslint"
                : check.kind === "test"
                  ? "node_test"
                  : check.kind === "build"
                    ? "build"
                    : "runtime",
          checkId: check.id,
          workspaceRoot: projectRoot,
        },
        files
      );
    }

    const passed = outcome.exitCode === 0;
    const summary = passed
      ? testSummary
        ? `Passed (${testSummary.passed}/${testSummary.total} tests passed)`
        : `Passed in ${outcome.durationMs}ms`
      : testSummary && testSummary.failed > 0
        ? `Failed (${testSummary.failed} failed, ${testSummary.passed} passed)`
        : `Failed with exit code ${outcome.exitCode ?? "unknown"} (${diagnostics.length} diagnostic(s))`;

    return {
      checkId: check.id,
      kind: check.kind,
      label: check.label,
      status: passed ? "passed" : "failed",
      exitCode: outcome.exitCode,
      durationMs: outcome.durationMs,
      summary,
      stdout: outcome.stdout,
      stderr: outcome.stderr,
      diagnostics,
      testSummary,
      startedAt,
      finishedAt,
    };
  }

  public async runVerification(
    request: VerificationRunRequest,
    externalSignal?: AbortSignal
  ): Promise<VerificationRunSummary> {
    const projectId = request.projectId.trim();
    if (!projectId) {
      throw new Error("projectId is required.");
    }

    if (this.activeRuns.has(projectId)) {
      throw new Error(
        `A verification run is already in progress for project "${projectId}". Cancel it or wait for it to finish.`
      );
    }

    // Validate every file path and reject traversal / secret files up front
    const projectRootCheck = this.materializer.getProjectRoot(projectId);
    for (const file of request.files) {
      this.materializer.resolveSafeFilePath(projectRootCheck, file.path);
    }

    const runId = `vrun_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const startedAt = new Date().toISOString();
    const startMs = Date.now();
    const mode = request.mode ?? "relevant";

    const detected = this.detectChecks(request.files);
    const selected = selectRelevantChecks(detected, {
      mode,
      selectedIds: request.checkIds,
      changedFiles: request.changedFiles,
      diagnosticCategories: request.diagnosticCategories,
      previousFailedCheckIds: request.previousFailedCheckIds,
    });

    if (selected.length === 0) {
      const summary: VerificationRunSummary = {
        runId,
        projectId,
        mode,
        overallStatus: "unverified",
        startedAt,
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - startMs,
        checks: detected.map((d) => ({
          checkId: d.id,
          kind: d.kind,
          label: d.label,
          status: d.available ? "skipped" : "unverified",
          exitCode: null,
          durationMs: 0,
          summary: d.reasonUnavailable ?? "Skipped by selection filter.",
          stdout: "",
          stderr: "",
          diagnostics: [],
          startedAt,
          finishedAt: new Date().toISOString(),
        })),
        diagnostics: [],
        counts: {
          passed: 0,
          failed: 0,
          skipped: detected.filter((d) => d.available).length,
          timedOut: 0,
          canceled: 0,
          unverified: detected.filter((d) => !d.available).length,
        },
      };
      this.recordHistory(projectId, summary);
      return summary;
    }

    const activeEntry: ActiveRunEntry = {
      runId,
      projectId,
      startedAt,
      controller: new AbortController(),
      currentCheckId: null,
      completedChecks: 0,
      totalChecks: selected.length,
      activeChildren: new Set(),
    };
    this.activeRuns.set(projectId, activeEntry);

    try {
      const projectRoot = this.materializer.materializeProject(projectId, request.files);
      const results: VerificationCheckResult[] = [];

      for (const check of selected) {
        if (activeEntry.controller.signal.aborted || externalSignal?.aborted) {
          results.push({
            checkId: check.id,
            kind: check.kind,
            label: check.label,
            status: "canceled",
            exitCode: null,
            durationMs: 0,
            summary: "Canceled before execution.",
            stdout: "",
            stderr: "",
            diagnostics: [],
            startedAt: new Date().toISOString(),
            finishedAt: new Date().toISOString(),
          });
          continue;
        }

        activeEntry.currentCheckId = check.id;
        const checkTimeout = request.timeoutMs ?? check.estimatedTimeoutMs;
        const res = await this.executeSingleCheck(
          check,
          projectRoot,
          request.files,
          checkTimeout,
          activeEntry,
          externalSignal
        );
        results.push(res);
        activeEntry.completedChecks += 1;
      }

      const counts = {
        passed: results.filter((r) => r.status === "passed").length,
        failed: results.filter((r) => r.status === "failed").length,
        skipped: results.filter((r) => r.status === "skipped").length,
        timedOut: results.filter((r) => r.status === "timed_out").length,
        canceled: results.filter((r) => r.status === "canceled").length,
        unverified: results.filter((r) => r.status === "unverified").length,
      };

      let overallStatus: VerificationOverallStatus;
      if (counts.canceled > 0 && counts.failed === 0 && counts.timedOut === 0) {
        overallStatus = "canceled";
      } else if (counts.failed > 0 || counts.timedOut > 0) {
        overallStatus = counts.passed > 0 ? "partial" : "failed";
      } else if (counts.passed > 0 && counts.unverified === 0) {
        overallStatus = "passed";
      } else {
        overallStatus = "unverified";
      }

      const allDiagnostics = groupAndDeduplicateDiagnostics(
        results.flatMap((r) => r.diagnostics)
      );

      const summary: VerificationRunSummary = {
        runId,
        projectId,
        mode,
        overallStatus,
        startedAt,
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - startMs,
        checks: results,
        diagnostics: allDiagnostics,
        counts,
      };

      this.recordHistory(projectId, summary);
      return summary;
    } finally {
      this.activeRuns.delete(projectId);
    }
  }
}
