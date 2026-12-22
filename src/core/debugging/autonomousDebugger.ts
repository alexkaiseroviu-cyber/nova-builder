import type { ProjectFile } from "../projects/models.js";
import type {
  AppliedFixRecord,
  AutonomousDebugIteration,
  AutonomousDebugLimits,
  AutonomousDebugReport,
  NormalizedDiagnostic,
  RootCauseDiagnosis,
  VerificationRunSummary,
} from "./contracts.js";
import { analyzeRootCause, type DebugAIClient } from "./aiDebugger.js";
import { applyFixAtomically, captureBaselineHashes } from "./fixApplicator.js";

export const DEFAULT_AUTONOMOUS_LIMITS: AutonomousDebugLimits = {
  maxIterations: 3,
  timeBudgetMs: 120_000,
  maxPatchFiles: 5,
  maxPatchLines: 200,
  requireApprovalBeforeApply: true,
};

export function clampAutonomousLimits(
  partial?: Partial<AutonomousDebugLimits>
): AutonomousDebugLimits {
  return {
    maxIterations: Math.max(
      1,
      Math.min(5, Math.round(partial?.maxIterations ?? DEFAULT_AUTONOMOUS_LIMITS.maxIterations))
    ),
    timeBudgetMs: Math.max(
      5_000,
      Math.min(300_000, Math.round(partial?.timeBudgetMs ?? DEFAULT_AUTONOMOUS_LIMITS.timeBudgetMs))
    ),
    maxPatchFiles: Math.max(
      1,
      Math.min(10, Math.round(partial?.maxPatchFiles ?? DEFAULT_AUTONOMOUS_LIMITS.maxPatchFiles))
    ),
    maxPatchLines: Math.max(
      10,
      Math.min(500, Math.round(partial?.maxPatchLines ?? DEFAULT_AUTONOMOUS_LIMITS.maxPatchLines))
    ),
    requireApprovalBeforeApply:
      partial?.requireApprovalBeforeApply ?? DEFAULT_AUTONOMOUS_LIMITS.requireApprovalBeforeApply,
  };
}

function failureSignature(diagnostics: readonly NormalizedDiagnostic[]): string {
  return diagnostics
    .filter((d) => d.severity === "error")
    .map((d) => d.fingerprint)
    .sort()
    .join("|");
}

export interface AutonomousDebugDependencies {
  projectName: string;
  providerId: string;
  model: string;
  baseUrl?: string;
  aiClient: DebugAIClient;
  getFiles: () => ProjectFile[];
  commitFiles: (files: ProjectFile[], record: AppliedFixRecord) => Promise<void>;
  runVerification: (
    files: ProjectFile[],
    changedFiles?: string[],
    signal?: AbortSignal
  ) => Promise<VerificationRunSummary>;
  onProgress?: (iteration: AutonomousDebugIteration) => void;
  onPendingDiagnosis?: (diagnosis: RootCauseDiagnosis) => void;
}

/**
 * Executes a strictly bounded, opt-in autonomous debugging loop.
 * Never runs infinitely, enforces patch/time/iteration caps, detects stalls,
 * and truthfully reports final verification status.
 */
export async function runBoundedAutonomousDebug(
  deps: AutonomousDebugDependencies,
  rawLimits?: Partial<AutonomousDebugLimits>,
  signal?: AbortSignal
): Promise<AutonomousDebugReport> {
  const limits = clampAutonomousLimits(rawLimits);
  const runId = `auto_dbg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const startedAt = new Date().toISOString();
  const startMs = Date.now();
  const iterations: AutonomousDebugIteration[] = [];
  const appliedFixIds: string[] = [];

  const isExpired = () => Date.now() - startMs >= limits.timeBudgetMs;
  const isCanceled = () => Boolean(signal?.aborted);

  // Initial real verification run
  let lastVerification = await deps.runVerification(deps.getFiles(), undefined, signal);

  if (lastVerification.overallStatus === "passed") {
    return {
      runId,
      status: "passed",
      truthfulSummary:
        "All executed verification checks already passed with 0 errors. No changes were needed.",
      iterations,
      appliedFixIds,
      finalVerification: lastVerification,
      startedAt,
      finishedAt: new Date().toISOString(),
    };
  }

  if (lastVerification.overallStatus === "unverified") {
    return {
      runId,
      status: "stopped_unverified",
      truthfulSummary:
        "Verification did not produce runnable checks; autonomous debugging stopped rather than guessing.",
      iterations,
      appliedFixIds,
      finalVerification: lastVerification,
      startedAt,
      finishedAt: new Date().toISOString(),
    };
  }

  let prevSig = failureSignature(lastVerification.diagnostics);

  for (let i = 1; i <= limits.maxIterations; i += 1) {
    if (isCanceled()) {
      return {
        runId,
        status: "stopped_canceled",
        truthfulSummary: `Stopped by user cancellation before iteration ${i}.`,
        iterations,
        appliedFixIds,
        finalVerification: lastVerification,
        startedAt,
        finishedAt: new Date().toISOString(),
      };
    }

    if (isExpired()) {
      return {
        runId,
        status: "stopped_time_budget",
        truthfulSummary: `Stopped after reaching the ${Math.round(limits.timeBudgetMs / 1000)}s time budget.`,
        iterations,
        appliedFixIds,
        finalVerification: lastVerification,
        startedAt,
        finishedAt: new Date().toISOString(),
      };
    }

    const iterStart = new Date().toISOString();
    const initialFiles = deps.getFiles();
    const baselineHashes = captureBaselineHashes(initialFiles);
    const initialErrors = lastVerification.diagnostics.filter((d) => d.severity === "error");

    let diagnosis: RootCauseDiagnosis;
    try {
      diagnosis = await analyzeRootCause({
        client: deps.aiClient,
        providerId: deps.providerId,
        model: deps.model,
        baseUrl: deps.baseUrl,
        projectName: deps.projectName,
        diagnostics: lastVerification.diagnostics,
        projectFiles: initialFiles,
        signal,
      });
    } catch (err) {
      const iter: AutonomousDebugIteration = {
        iteration: i,
        startedAt: iterStart,
        finishedAt: new Date().toISOString(),
        initialErrorCount: initialErrors.length,
        finalErrorCount: initialErrors.length,
        outcome: isCanceled() ? "canceled" : "failed",
        note: err instanceof Error ? err.message : "AI diagnosis failed.",
      };
      iterations.push(iter);
      deps.onProgress?.(iter);
      return {
        runId,
        status: isCanceled() ? "stopped_canceled" : "failed",
        truthfulSummary: `Iteration ${i} failed during AI root-cause analysis: ${iter.note}`,
        iterations,
        appliedFixIds,
        finalVerification: lastVerification,
        startedAt,
        finishedAt: new Date().toISOString(),
      };
    }

    if (diagnosis.proposedFixes.length === 0) {
      const iter: AutonomousDebugIteration = {
        iteration: i,
        startedAt: iterStart,
        finishedAt: new Date().toISOString(),
        initialErrorCount: initialErrors.length,
        finalErrorCount: initialErrors.length,
        diagnosis,
        outcome: "no_fix_proposed",
        note: "AI diagnosis did not propose any file changes.",
      };
      iterations.push(iter);
      deps.onProgress?.(iter);
      return {
        runId,
        status: "stopped_stalled",
        truthfulSummary: "Stopped because AI diagnosis proposed no actionable file patches.",
        iterations,
        appliedFixIds,
        finalVerification: lastVerification,
        startedAt,
        finishedAt: new Date().toISOString(),
      };
    }

    if (limits.requireApprovalBeforeApply) {
      deps.onPendingDiagnosis?.(diagnosis);
      const iter: AutonomousDebugIteration = {
        iteration: i,
        startedAt: iterStart,
        finishedAt: new Date().toISOString(),
        initialErrorCount: initialErrors.length,
        finalErrorCount: initialErrors.length,
        diagnosis,
        outcome: "awaiting_approval",
        note: "Paused for explicit user approval before applying proposed patch.",
      };
      iterations.push(iter);
      deps.onProgress?.(iter);
      return {
        runId,
        status: "stopped_awaiting_approval",
        truthfulSummary:
          "Diagnosis ready and paused for explicit user approval before modifying files.",
        iterations,
        appliedFixIds,
        finalVerification: lastVerification,
        startedAt,
        finishedAt: new Date().toISOString(),
      };
    }

    const applied = applyFixAtomically({
      currentFiles: deps.getFiles(),
      diagnosisId: diagnosis.id,
      summary: diagnosis.rootCauseSummary,
      patches: diagnosis.proposedFixes,
      baselineHashes,
      limits: {
        maxPatchFiles: limits.maxPatchFiles,
        maxPatchLines: limits.maxPatchLines,
      },
    });

    if (!applied.ok || !applied.record) {
      const isConflict = applied.conflicts.length > 0;
      const iter: AutonomousDebugIteration = {
        iteration: i,
        startedAt: iterStart,
        finishedAt: new Date().toISOString(),
        initialErrorCount: initialErrors.length,
        finalErrorCount: initialErrors.length,
        diagnosis,
        outcome: isConflict ? "apply_conflict" : "patch_rejected_limits",
        note: applied.errors.join("; "),
      };
      iterations.push(iter);
      deps.onProgress?.(iter);
      return {
        runId,
        status: "stopped_limits",
        truthfulSummary: `Stopped before applying patch: ${iter.note}`,
        iterations,
        appliedFixIds,
        finalVerification: lastVerification,
        startedAt,
        finishedAt: new Date().toISOString(),
      };
    }

    await deps.commitFiles(applied.files, applied.record);
    appliedFixIds.push(applied.record.id);

    // Re-run real verification
    const nextVerification = await deps.runVerification(
      applied.files,
      applied.record.affectedPaths,
      signal
    );
    lastVerification = nextVerification;
    const nextErrors = nextVerification.diagnostics.filter((d) => d.severity === "error");
    const nextSig = failureSignature(nextVerification.diagnostics);

    if (nextVerification.overallStatus === "passed") {
      const iter: AutonomousDebugIteration = {
        iteration: i,
        startedAt: iterStart,
        finishedAt: new Date().toISOString(),
        initialErrorCount: initialErrors.length,
        finalErrorCount: 0,
        diagnosis,
        appliedFixId: applied.record.id,
        verification: nextVerification,
        outcome: "fixed",
        note: "Fix applied and all executed verification checks passed.",
      };
      iterations.push(iter);
      deps.onProgress?.(iter);
      return {
        runId,
        status: "passed",
        truthfulSummary: `Resolved in ${i} iteration${i === 1 ? "" : "s"}: all executed verification checks passed.`,
        iterations,
        appliedFixIds,
        finalVerification: nextVerification,
        startedAt,
        finishedAt: new Date().toISOString(),
      };
    }

    if (nextSig === prevSig && nextErrors.length >= initialErrors.length) {
      const iter: AutonomousDebugIteration = {
        iteration: i,
        startedAt: iterStart,
        finishedAt: new Date().toISOString(),
        initialErrorCount: initialErrors.length,
        finalErrorCount: nextErrors.length,
        diagnosis,
        appliedFixId: applied.record.id,
        verification: nextVerification,
        outcome: "stalled",
        note: "Verification reported the same failure signature with no error reduction.",
      };
      iterations.push(iter);
      deps.onProgress?.(iter);
      return {
        runId,
        status: "stopped_stalled",
        truthfulSummary: `Stopped at iteration ${i}: no progress detected (${nextErrors.length} error(s) remain).`,
        iterations,
        appliedFixIds,
        finalVerification: nextVerification,
        startedAt,
        finishedAt: new Date().toISOString(),
      };
    }

    prevSig = nextSig;
    const iter: AutonomousDebugIteration = {
      iteration: i,
      startedAt: iterStart,
      finishedAt: new Date().toISOString(),
      initialErrorCount: initialErrors.length,
      finalErrorCount: nextErrors.length,
      diagnosis,
      appliedFixId: applied.record.id,
      verification: nextVerification,
      outcome: "progressed",
      note: `Errors changed from ${initialErrors.length} to ${nextErrors.length}; continuing within safety budget.`,
    };
    iterations.push(iter);
    deps.onProgress?.(iter);
  }

  return {
    runId,
    status: "stopped_max_iterations",
    truthfulSummary: `Reached safety limit of ${limits.maxIterations} iteration(s); ${lastVerification.diagnostics.filter((d) => d.severity === "error").length} error(s) still remain.`,
    iterations,
    appliedFixIds,
    finalVerification: lastVerification,
    startedAt,
    finishedAt: new Date().toISOString(),
  };
}
