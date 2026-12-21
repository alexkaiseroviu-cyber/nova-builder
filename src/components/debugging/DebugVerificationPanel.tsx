import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Bot,
  Bug,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  FileCode2,
  GitCompare,
  History,
  Info,
  Loader2,
  Play,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Square,
  XCircle,
} from "lucide-react";
import { analyzeRootCause } from "../../core/debugging/aiDebugger";
import {
  DEFAULT_AUTONOMOUS_LIMITS,
  runBoundedAutonomousDebug,
} from "../../core/debugging/autonomousDebugger";
import type {
  AppliedFixRecord,
  AutonomousDebugLimits,
  AutonomousDebugReport,
  DetectedVerificationCheck,
  DiagnosticCategory,
  DiagnosticSeverity,
  FixApplyConflict,
  NormalizedDiagnostic,
  RootCauseDiagnosis,
  VerificationCheckResult,
  VerificationCheckStatus,
  VerificationRunMode,
  VerificationRunSummary,
} from "../../core/debugging/contracts";
import {
  groupAndDeduplicateDiagnostics,
  normalizeRuntimeDiagnostics,
} from "../../core/debugging/diagnosticsEngine";
import {
  applyFixAtomically,
  captureBaselineHashes,
  revertFixAtomically,
} from "../../core/debugging/fixApplicator";
import type { VerificationClient } from "../../core/debugging/verificationClient";
import type { GatewayAIClient } from "../../core/ai/gatewayClient";
import type { ProjectFile } from "../../core/projects/models";
import type { RuntimeDiagnostic } from "../../core/runtime/contracts";
import type { AppSettings } from "../../core/settings/models";

export interface DebugDiffPreviewTarget {
  path: string;
  action: "create" | "update" | "delete";
  oldContent: string | null;
  newContent: string | null;
  rationale: string;
  recordId: string;
}

interface DebugVerificationPanelProps {
  projectId: string;
  projectName: string;
  files: ProjectFile[];
  runtimeDiagnostics: RuntimeDiagnostic[];
  settings: AppSettings;
  gatewayReachable: boolean;
  gatewayClient: GatewayAIClient;
  verificationClient: VerificationClient;
  onJumpToFile: (path: string, line?: number) => void;
  onInspectDiff: (target: DebugDiffPreviewTarget) => void;
  onCommitProjectFiles: (
    nextFiles: ProjectFile[],
    changedPaths: string[]
  ) => Promise<void>;
}

function statusBadgeStyle(status: VerificationCheckStatus): string {
  switch (status) {
    case "passed":
      return "border-emerald-500/30 bg-emerald-500/15 text-emerald-300";
    case "failed":
      return "border-rose-500/30 bg-rose-500/15 text-rose-300";
    case "timed_out":
      return "border-amber-500/30 bg-amber-500/15 text-amber-300";
    case "canceled":
      return "border-slate-600 bg-slate-800 text-slate-300";
    case "skipped":
      return "border-slate-700 bg-slate-800/70 text-slate-400";
    default:
      return "border-indigo-500/30 bg-indigo-500/15 text-indigo-300";
  }
}

function confidenceBadgeStyle(confidence: RootCauseDiagnosis["confidence"]): string {
  if (confidence === "high") {
    return "border-emerald-500/30 bg-emerald-500/15 text-emerald-300";
  }
  if (confidence === "medium") {
    return "border-amber-500/30 bg-amber-500/15 text-amber-300";
  }
  return "border-rose-500/30 bg-rose-500/15 text-rose-300";
}

export function DebugVerificationPanel({
  projectId,
  projectName,
  files,
  runtimeDiagnostics,
  settings,
  gatewayReachable,
  gatewayClient,
  verificationClient,
  onJumpToFile,
  onInspectDiff,
  onCommitProjectFiles,
}: DebugVerificationPanelProps) {
  const [detectedChecks, setDetectedChecks] = useState<DetectedVerificationCheck[]>([]);
  const [latestRun, setLatestRun] = useState<VerificationRunSummary | null>(null);
  const [runHistory, setRunHistory] = useState<VerificationRunSummary[]>([]);
  const [isRunningVerification, setIsRunningVerification] = useState(false);
  const [verificationError, setVerificationError] = useState<string | null>(null);
  const [autoVerifyAfterApply, setAutoVerifyAfterApply] = useState(true);

  const [severityFilter, setSeverityFilter] = useState<DiagnosticSeverity | "all">("all");
  const [categoryFilter, setCategoryFilter] = useState<DiagnosticCategory | "all">("all");
  const [expandedDiagId, setExpandedDiagId] = useState<string | null>(null);
  const [expandedCheckId, setExpandedCheckId] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);

  // AI Root-Cause Analysis & Fix Review state
  const [debugGoal, setDebugGoal] = useState("");
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [diagnosisError, setDiagnosisError] = useState<string | null>(null);
  const [diagnosis, setDiagnosis] = useState<RootCauseDiagnosis | null>(null);
  const [diagnosisBaselineHashes, setDiagnosisBaselineHashes] = useState<
    Record<string, string>
  >({});
  const [applyConflicts, setApplyConflicts] = useState<FixApplyConflict[]>([]);
  const [appliedFixes, setAppliedFixes] = useState<AppliedFixRecord[]>([]);
  const [isApplyingFix, setIsApplyingFix] = useState(false);
  const [actionBanner, setActionBanner] = useState<string | null>(null);

  // Bounded Autonomous Debug state (opt-in)
  const [showAutonomous, setShowAutonomous] = useState(false);
  const [autonomousLimits, setAutonomousLimits] = useState<AutonomousDebugLimits>(
    DEFAULT_AUTONOMOUS_LIMITS
  );
  const [isAutonomousRunning, setIsAutonomousRunning] = useState(false);
  const [autonomousReport, setAutonomousReport] =
    useState<AutonomousDebugReport | null>(null);

  const verifyAbortRef = useRef<AbortController | null>(null);
  const autoAbortRef = useRef<AbortController | null>(null);
  const filesRef = useRef<ProjectFile[]>(files);
  filesRef.current = files;

  // Detect available verification checks when project changes
  useEffect(() => {
    let active = true;
    if (!gatewayReachable) return;
    void verificationClient
      .detectChecks(
        projectId,
        filesRef.current.map((f) => ({ path: f.path, content: f.content }))
      )
      .then((res) => {
        if (active) setDetectedChecks(res.checks);
      })
      .catch(() => {
        // Non-fatal
      });
    void verificationClient
      .getHistory(projectId)
      .then((res) => {
        if (active) setRunHistory(res.runs);
      })
      .catch(() => {
        // Non-fatal
      });
    return () => {
      active = false;
    };
  }, [projectId, gatewayReachable, verificationClient, files.length]);

  const unifiedDiagnostics = useMemo<NormalizedDiagnostic[]>(() => {
    const normalizedRuntime = normalizeRuntimeDiagnostics(runtimeDiagnostics, files);
    const verificationDiags = latestRun?.diagnostics ?? [];
    return groupAndDeduplicateDiagnostics([
      ...verificationDiags,
      ...normalizedRuntime,
    ]);
  }, [runtimeDiagnostics, latestRun, files]);

  const counts = useMemo(() => {
    let errors = 0;
    let warnings = 0;
    let infos = 0;
    for (const d of unifiedDiagnostics) {
      if (d.severity === "error") errors += 1;
      else if (d.severity === "warning") warnings += 1;
      else infos += 1;
    }
    return { errors, warnings, infos };
  }, [unifiedDiagnostics]);

  const categories = useMemo(() => {
    const set = new Set<DiagnosticCategory>();
    for (const d of unifiedDiagnostics) set.add(d.category);
    return Array.from(set).sort();
  }, [unifiedDiagnostics]);

  const filteredDiagnostics = useMemo(() => {
    return unifiedDiagnostics.filter((d) => {
      if (severityFilter !== "all" && d.severity !== severityFilter) return false;
      if (categoryFilter !== "all" && d.category !== categoryFilter) return false;
      return true;
    });
  }, [unifiedDiagnostics, severityFilter, categoryFilter]);

  const previousFailedCheckIds = useMemo(() => {
    if (!latestRun) return [];
    return latestRun.checks
      .filter((c) => c.status === "failed" || c.status === "timed_out")
      .map((c) => c.checkId);
  }, [latestRun]);

  const runVerification = useCallback(
    async (
      mode: VerificationRunMode,
      overrideFiles?: ProjectFile[],
      changedFiles?: string[]
    ): Promise<VerificationRunSummary | null> => {
      setIsRunningVerification(true);
      setVerificationError(null);
      const controller = new AbortController();
      verifyAbortRef.current = controller;

      const targetFiles = overrideFiles ?? filesRef.current;
      try {
        const summary = await verificationClient.runVerification(
          {
            projectId,
            files: targetFiles.map((f) => ({ path: f.path, content: f.content })),
            mode,
            changedFiles,
            diagnosticCategories: categories,
            previousFailedCheckIds,
          },
          controller.signal
        );
        setLatestRun(summary);
        setRunHistory((prev) => [summary, ...prev].slice(0, 20));
        return summary;
      } catch (err) {
        if (!controller.signal.aborted) {
          setVerificationError(
            err instanceof Error ? err.message : "Verification run failed."
          );
        }
        return null;
      } finally {
        verifyAbortRef.current = null;
        setIsRunningVerification(false);
      }
    },
    [projectId, verificationClient, categories, previousFailedCheckIds]
  );

  const handleCancelVerification = useCallback(() => {
    verifyAbortRef.current?.abort();
    void verificationClient.cancelVerification(projectId, latestRun?.runId);
  }, [projectId, latestRun?.runId, verificationClient]);

  const handleAnalyzeRootCause = useCallback(async () => {
    if (unifiedDiagnostics.length === 0) {
      setDiagnosisError("No diagnostics available to analyze. Run verification first.");
      return;
    }
    setIsAnalyzing(true);
    setDiagnosisError(null);
    setApplyConflicts([]);
    setActionBanner(null);

    try {
      const baseline = captureBaselineHashes(filesRef.current);
      const result = await analyzeRootCause({
        client: gatewayClient,
        providerId: settings.defaultAIProviderId,
        model: settings.defaultAIModel,
        baseUrl: settings.providerEndpoints[settings.defaultAIProviderId],
        projectName,
        diagnostics: unifiedDiagnostics,
        projectFiles: filesRef.current.map((f) => ({
          path: f.path,
          content: f.content,
        })),
        userGoal: debugGoal || undefined,
      });
      setDiagnosis(result);
      setDiagnosisBaselineHashes(baseline);
    } catch (err) {
      setDiagnosisError(
        err instanceof Error ? err.message : "AI root-cause analysis failed."
      );
    } finally {
      setIsAnalyzing(false);
    }
  }, [
    unifiedDiagnostics,
    gatewayClient,
    settings,
    projectName,
    debugGoal,
  ]);

  const handleApproveAndApplyFix = useCallback(
    async (forceIgnoreConflicts = false) => {
      if (!diagnosis || diagnosis.proposedFixes.length === 0) return;
      setIsApplyingFix(true);
      setApplyConflicts([]);
      setActionBanner(null);

      try {
        const applied = applyFixAtomically({
          currentFiles: filesRef.current,
          diagnosisId: diagnosis.id,
          summary: diagnosis.rootCauseSummary,
          patches: diagnosis.proposedFixes,
          baselineHashes: diagnosisBaselineHashes,
          forceIgnoreConflicts,
        });

        if (!applied.ok || !applied.record) {
          setApplyConflicts(applied.conflicts);
          setDiagnosisError(applied.errors.join(" "));
          return;
        }

        await onCommitProjectFiles(applied.files, applied.record.affectedPaths);
        let record = applied.record;

        if (autoVerifyAfterApply && gatewayReachable) {
          const verifySummary = await runVerification(
            "relevant",
            applied.files,
            applied.record.affectedPaths
          );
          if (verifySummary) {
            record = {
              ...record,
              verificationStatus:
                verifySummary.overallStatus === "passed"
                  ? "passed"
                  : verifySummary.overallStatus === "partial"
                    ? "partial"
                    : verifySummary.overallStatus === "failed"
                      ? "failed"
                      : "unverified",
            };
            setActionBanner(
              verifySummary.overallStatus === "passed"
                ? "Fix applied and verified: all executed checks passed."
                : `Fix applied. Post-apply verification status: ${verifySummary.overallStatus}.`
            );
          } else {
            setActionBanner("Fix applied (verification did not complete; status unverified).");
          }
        } else {
          setActionBanner(
            "Fix applied with snapshot saved. Run verification to confirm."
          );
        }

        setAppliedFixes((prev) => [record, ...prev]);
        setDiagnosis(null);
      } catch (err) {
        setDiagnosisError(
          err instanceof Error ? err.message : "Failed to apply fix."
        );
      } finally {
        setIsApplyingFix(false);
      }
    },
    [
      diagnosis,
      diagnosisBaselineHashes,
      onCommitProjectFiles,
      autoVerifyAfterApply,
      gatewayReachable,
      runVerification,
    ]
  );

  const handleRevertFix = useCallback(
    async (record: AppliedFixRecord) => {
      if (record.reverted) return;
      const reverted = revertFixAtomically(filesRef.current, record);
      await onCommitProjectFiles(reverted.files, record.affectedPaths);
      setAppliedFixes((prev) =>
        prev.map((item) => (item.id === record.id ? reverted.record : item))
      );
      setActionBanner(`Reverted fix "${record.summary}".`);
    },
    [onCommitProjectFiles]
  );

  const handleStartAutonomousDebug = useCallback(async () => {
    setIsAutonomousRunning(true);
    setAutonomousReport(null);
    setDiagnosisError(null);
    setActionBanner(null);

    const controller = new AbortController();
    autoAbortRef.current = controller;

    try {
      const report = await runBoundedAutonomousDebug(
        {
          projectName,
          providerId: settings.defaultAIProviderId,
          model: settings.defaultAIModel,
          baseUrl: settings.providerEndpoints[settings.defaultAIProviderId],
          aiClient: gatewayClient,
          getFiles: () => filesRef.current,
          commitFiles: async (nextFiles, record) => {
            await onCommitProjectFiles(nextFiles, record.affectedPaths);
            setAppliedFixes((prev) => [record, ...prev]);
          },
          runVerification: async (targetFiles, changedFiles, sig) => {
            const summary = await verificationClient.runVerification(
              {
                projectId,
                files: targetFiles.map((f) => ({ path: f.path, content: f.content })),
                mode: "relevant",
                changedFiles,
              },
              sig
            );
            setLatestRun(summary);
            setRunHistory((prev) => [summary, ...prev].slice(0, 20));
            return summary;
          },
          onPendingDiagnosis: (pending) => {
            setDiagnosis(pending);
            setDiagnosisBaselineHashes(captureBaselineHashes(filesRef.current));
          },
        },
        autonomousLimits,
        controller.signal
      );
      setAutonomousReport(report);
    } catch (err) {
      setDiagnosisError(
        err instanceof Error ? err.message : "Autonomous debug run failed."
      );
    } finally {
      autoAbortRef.current = null;
      setIsAutonomousRunning(false);
    }
  }, [
    projectId,
    projectName,
    settings,
    gatewayClient,
    verificationClient,
    autonomousLimits,
    onCommitProjectFiles,
  ]);

  const handleStopAutonomousDebug = useCallback(() => {
    autoAbortRef.current?.abort();
    void verificationClient.cancelVerification(projectId);
  }, [projectId, verificationClient]);

  const handleRevertAllApplied = useCallback(async () => {
    let current = filesRef.current;
    const updated: AppliedFixRecord[] = [];
    for (const rec of appliedFixes) {
      if (!rec.reverted) {
        const res = revertFixAtomically(current, rec);
        current = res.files;
        updated.push(res.record);
      } else {
        updated.push(rec);
      }
    }
    await onCommitProjectFiles(
      current,
      appliedFixes.flatMap((r) => r.affectedPaths)
    );
    setAppliedFixes(updated);
    setActionBanner("Reverted all applied debugging fixes to pre-fix snapshots.");
  }, [appliedFixes, onCommitProjectFiles]);

  return (
    <section
      aria-label="Debugging and Verification panel"
      className="flex h-full min-h-[420px] flex-col bg-slate-950 text-slate-100"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/80 px-3 py-2">
        <div className="flex items-center gap-2">
          <Bug className="h-4 w-4 text-indigo-400" />
          <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-200">
            Debug &amp; Verify
          </h2>
          {counts.errors > 0 && (
            <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-rose-300">
              {counts.errors} err
            </span>
          )}
          {counts.warnings > 0 && (
            <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
              {counts.warnings} warn
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {isRunningVerification ? (
            <button
              type="button"
              onClick={handleCancelVerification}
              className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/15 px-2 py-1 text-[11px] font-medium text-rose-200 hover:bg-rose-500/25"
            >
              <Square className="h-3 w-3" />
              Cancel
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={!gatewayReachable}
                onClick={() => void runVerification("relevant")}
                className="inline-flex items-center gap-1 rounded bg-indigo-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                <Play className="h-3 w-3" />
                Run Relevant
              </button>
              <button
                type="button"
                disabled={!gatewayReachable}
                onClick={() => void runVerification("all")}
                className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
              >
                Run All
              </button>
              {previousFailedCheckIds.length > 0 && (
                <button
                  type="button"
                  disabled={!gatewayReachable}
                  onClick={() => void runVerification("failed_only")}
                  className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[11px] font-medium text-rose-200 hover:bg-rose-500/20 disabled:opacity-50"
                >
                  Run Failed
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 space-y-3 overflow-y-auto p-3 text-xs">
        {!gatewayReachable && (
          <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-amber-200">
            Local gateway is offline. Start the gateway to run isolated verification checks and AI root-cause analysis.
          </div>
        )}

        {verificationError && (
          <div className="rounded-md border border-rose-500/40 bg-rose-500/10 px-2.5 py-2 text-rose-200">
            {verificationError}
          </div>
        )}

        {diagnosisError && (
          <div className="rounded-md border border-rose-500/40 bg-rose-500/10 px-2.5 py-2 text-rose-200">
            {diagnosisError}
          </div>
        )}

        {actionBanner && (
          <div className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-2 text-emerald-200">
            {actionBanner}
          </div>
        )}

        {/* Verification Checks Summary */}
        <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-2.5">
          <div className="mb-2 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-slate-200">Verification Checks</span>
              {latestRun && (
                <span
                  className={
                    "rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase " +
                    statusBadgeStyle(
                      latestRun.overallStatus === "passed"
                        ? "passed"
                        : latestRun.overallStatus === "canceled"
                          ? "canceled"
                          : latestRun.overallStatus === "unverified"
                            ? "unverified"
                            : "failed"
                    )
                  }
                >
                  {latestRun.overallStatus}
                </span>
              )}
              {isRunningVerification && (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-400" />
              )}
            </div>

            <div className="flex items-center gap-2">
              <label className="inline-flex items-center gap-1 text-[11px] text-slate-400">
                <input
                  type="checkbox"
                  checked={autoVerifyAfterApply}
                  onChange={(e) => setAutoVerifyAfterApply(e.target.checked)}
                  className="rounded border-slate-700 bg-slate-900"
                />
                Auto-verify
              </label>
              {runHistory.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowHistory((v) => !v)}
                  className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-slate-200"
                >
                  <History className="h-3 w-3" />
                  History ({runHistory.length})
                </button>
              )}
            </div>
          </div>

          {latestRun ? (
            <div className="space-y-1.5">
              {latestRun.checks.map((check: VerificationCheckResult) => {
                const expanded = expandedCheckId === check.checkId;
                return (
                  <div
                    key={check.checkId}
                    className="rounded border border-slate-800 bg-slate-950/70"
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedCheckId(expanded ? null : check.checkId)
                      }
                      className="flex w-full items-center justify-between gap-2 px-2 py-1.5 text-left hover:bg-slate-900/60"
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        {expanded ? (
                          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                        )}
                        <span className="truncate font-medium text-slate-200">
                          {check.label}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <span className="text-[10px] text-slate-500">
                          {check.durationMs}ms
                        </span>
                        <span
                          className={
                            "rounded border px-1.5 py-0.5 text-[10px] font-medium uppercase " +
                            statusBadgeStyle(check.status)
                          }
                        >
                          {check.status}
                        </span>
                      </div>
                    </button>

                    {expanded && (
                      <div className="space-y-1.5 border-t border-slate-800 px-2.5 py-2 text-[11px]">
                        <div className="text-slate-300">
                          {check.summary}
                          {check.exitCode !== null && (
                            <span className="ml-2 text-slate-500">
                              (exit {check.exitCode})
                            </span>
                          )}
                        </div>
                        {check.testSummary && check.testSummary.total > 0 && (
                          <div className="rounded border border-slate-800 bg-slate-900/70 p-2">
                            <div className="mb-1 text-[10px] font-semibold uppercase text-slate-400">
                              Tests: {check.testSummary.passed} passed /{" "}
                              {check.testSummary.failed} failed /{" "}
                              {check.testSummary.skipped} skipped
                            </div>
                            {check.testSummary.suites.map((suite) => (
                              <div key={suite.name} className="space-y-0.5">
                                {suite.tests.map((tc, idx) => (
                                  <div
                                    key={`${tc.name}-${idx}`}
                                    className="flex items-center justify-between gap-2 text-[11px]"
                                  >
                                    <span
                                      className={
                                        tc.status === "passed"
                                          ? "text-emerald-300"
                                          : tc.status === "failed"
                                            ? "text-rose-300"
                                            : "text-slate-400"
                                      }
                                    >
                                      {tc.status === "passed"
                                        ? "✓"
                                        : tc.status === "failed"
                                          ? "✖"
                                          : "○"}{" "}
                                      {tc.name}
                                    </span>
                                    {tc.file && (
                                      <button
                                        type="button"
                                        onClick={() => onJumpToFile(tc.file!, tc.line)}
                                        className="text-[10px] text-indigo-300 hover:underline"
                                      >
                                        {tc.file}
                                        {tc.line ? `:${tc.line}` : ""}
                                      </button>
                                    )}
                                  </div>
                                ))}
                              </div>
                            ))}
                          </div>
                        )}
                        {(check.stdout || check.stderr) && (
                          <pre className="max-h-36 overflow-auto rounded bg-slate-900 p-2 font-mono text-[10px] text-slate-300">
                            {[check.stdout, check.stderr].filter(Boolean).join("\n")}
                          </pre>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : detectedChecks.length > 0 ? (
            <div className="space-y-1 text-[11px] text-slate-400">
              <div>Detected {detectedChecks.length} check(s) ready to run:</div>
              <div className="flex flex-wrap gap-1">
                {detectedChecks.map((c) => (
                  <span
                    key={c.id}
                    className={
                      "rounded border px-1.5 py-0.5 text-[10px] " +
                      (c.available
                        ? "border-slate-700 bg-slate-800 text-slate-200"
                        : "border-slate-800 bg-slate-900 text-slate-500")
                    }
                    title={c.reasonUnavailable ?? c.commandPreview}
                  >
                    {c.label}
                  </span>
                ))}
              </div>
            </div>
          ) : (
            <p className="text-[11px] text-slate-500">
              Click Run Relevant or Run All to execute isolated verification checks.
            </p>
          )}

          {showHistory && runHistory.length > 0 && (
            <div className="mt-2 border-t border-slate-800 pt-2">
              <div className="mb-1 text-[10px] font-semibold uppercase text-slate-400">
                Recent Runs
              </div>
              <div className="space-y-1">
                {runHistory.slice(0, 6).map((run) => (
                  <button
                    key={run.runId}
                    type="button"
                    onClick={() => setLatestRun(run)}
                    className="flex w-full items-center justify-between rounded border border-slate-800 bg-slate-950/60 px-2 py-1 text-[11px] hover:bg-slate-900"
                  >
                    <span className="flex items-center gap-1.5 text-slate-300">
                      <Clock className="h-3 w-3 text-slate-500" />
                      {run.mode} ({run.counts.passed}✓ / {run.counts.failed}✖)
                    </span>
                    <span className="text-[10px] text-slate-500">
                      {run.durationMs}ms
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* AI Root-Cause Analysis & Proposed Fix Review */}
        <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-2.5">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 font-semibold text-slate-200">
              <Sparkles className="h-3.5 w-3.5 text-indigo-400" />
              AI Root-Cause Analysis
            </span>
            <button
              type="button"
              disabled={isAnalyzing || !gatewayReachable || unifiedDiagnostics.length === 0}
              onClick={() => void handleAnalyzeRootCause()}
              className="inline-flex items-center gap-1 rounded bg-indigo-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              {isAnalyzing ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Bot className="h-3 w-3" />
              )}
              Analyze Root Cause
            </button>
          </div>

          <input
            type="text"
            value={debugGoal}
            onChange={(e) => setDebugGoal(e.target.value)}
            placeholder="Optional note (e.g., focus on test failure in math.test.mjs)"
            className="mb-2 w-full rounded border border-slate-800 bg-slate-950 px-2 py-1 text-[11px] text-slate-200 placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
          />

          {diagnosis && (
            <div className="space-y-2 rounded border border-indigo-500/30 bg-slate-950/90 p-2.5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="font-semibold text-slate-100">
                  {diagnosis.rootCauseSummary}
                </div>
                <span
                  className={
                    "rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase " +
                    confidenceBadgeStyle(diagnosis.confidence)
                  }
                >
                  {diagnosis.confidence} confidence
                </span>
              </div>

              <p className="text-[11px] leading-relaxed text-slate-300">
                {diagnosis.explanation}
              </p>

              {diagnosis.evidence.length > 0 && (
                <div>
                  <div className="text-[10px] font-semibold uppercase text-slate-400">
                    Observable Evidence
                  </div>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] text-slate-300">
                    {diagnosis.evidence.map((ev, i) => (
                      <li key={i}>{ev}</li>
                    ))}
                  </ul>
                </div>
              )}

              {diagnosis.cascadingDiagnosticIds.length > 0 && (
                <div className="text-[10px] text-slate-400">
                  Linked {diagnosis.cascadingDiagnosticIds.length} cascading diagnostic(s) to this root cause.
                </div>
              )}

              {applyConflicts.length > 0 && (
                <div className="rounded border border-amber-500/40 bg-amber-500/10 p-2 text-[11px] text-amber-200">
                  <div className="font-semibold">File Conflict Detected</div>
                  <ul className="mt-1 list-disc pl-4">
                    {applyConflicts.map((c) => (
                      <li key={c.path}>
                        {c.path}: {c.reason}
                      </li>
                    ))}
                  </ul>
                  <button
                    type="button"
                    onClick={() => void handleApproveAndApplyFix(true)}
                    className="mt-1.5 rounded border border-amber-400/50 bg-amber-500/20 px-2 py-0.5 text-[10px] font-semibold text-amber-100 hover:bg-amber-500/30"
                  >
                    Apply Anyway (Overwrite Newer Edits)
                  </button>
                </div>
              )}

              {diagnosis.proposedFixes.length > 0 ? (
                <div className="space-y-1.5 border-t border-slate-800 pt-2">
                  <div className="text-[10px] font-semibold uppercase text-slate-400">
                    Proposed Fix ({diagnosis.proposedFixes.length} file(s))
                  </div>
                  {diagnosis.proposedFixes.map((fix) => {
                    const existing = files.find((f) => f.path === fix.path);
                    return (
                      <div
                        key={fix.path}
                        className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-800 bg-slate-900/70 px-2 py-1.5"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="rounded bg-slate-800 px-1 py-0.5 text-[10px] font-semibold uppercase text-indigo-300">
                              {fix.action}
                            </span>
                            <span className="truncate font-mono text-[11px] text-slate-200">
                              {fix.path}
                            </span>
                          </div>
                          <div className="truncate text-[10px] text-slate-400">
                            {fix.rationale}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            onInspectDiff({
                              path: fix.path,
                              action: fix.action,
                              oldContent: existing ? existing.content : null,
                              newContent:
                                fix.action === "delete" ? null : (fix.content ?? ""),
                              rationale: fix.rationale,
                              recordId: diagnosis.id,
                            })
                          }
                          className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[10px] font-medium text-slate-200 hover:bg-slate-700"
                        >
                          <GitCompare className="h-3 w-3" />
                          Inspect Diff
                        </button>
                      </div>
                    );
                  })}

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={isApplyingFix}
                      onClick={() => void handleApproveAndApplyFix(false)}
                      className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Approve &amp; Apply Fix
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDiagnosis(null);
                        setApplyConflicts([]);
                      }}
                      className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:bg-slate-700"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      Reject
                    </button>
                  </div>
                </div>
              ) : (
                <div className="text-[11px] text-slate-400">
                  No automatic file patch proposed for this diagnosis.
                </div>
              )}
            </div>
          )}

          {appliedFixes.length > 0 && (
            <div className="mt-2 space-y-1 border-t border-slate-800 pt-2">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-semibold uppercase text-slate-400">
                  Applied Fix Snapshots ({appliedFixes.length})
                </span>
                {appliedFixes.some((f) => !f.reverted) && (
                  <button
                    type="button"
                    onClick={() => void handleRevertAllApplied()}
                    className="text-[10px] text-amber-300 hover:underline"
                  >
                    Revert All
                  </button>
                )}
              </div>
              {appliedFixes.slice(0, 4).map((rec) => (
                <div
                  key={rec.id}
                  className="flex items-center justify-between gap-2 rounded border border-slate-800 bg-slate-950/70 px-2 py-1 text-[11px]"
                >
                  <div className="min-w-0">
                    <div className="truncate text-slate-200">{rec.summary}</div>
                    <div className="text-[10px] text-slate-500">
                      {rec.affectedPaths.join(", ")} · {rec.verificationStatus}
                    </div>
                  </div>
                  {rec.reverted ? (
                    <span className="text-[10px] text-slate-500">Reverted</span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleRevertFix(rec)}
                      className="inline-flex shrink-0 items-center gap-1 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] text-amber-200 hover:bg-slate-700"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Revert
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Optional Bounded Autonomous Debugging Mode (Opt-in) */}
        <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-2.5">
          <button
            type="button"
            onClick={() => setShowAutonomous((v) => !v)}
            className="flex w-full items-center justify-between text-left"
          >
            <span className="flex items-center gap-1.5 font-semibold text-slate-200">
              <ShieldAlert className="h-3.5 w-3.5 text-amber-400" />
              Autonomous Debug (Opt-in, Bounded)
            </span>
            {showAutonomous ? (
              <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
            )}
          </button>

          {showAutonomous && (
            <div className="mt-2 space-y-2 border-t border-slate-800 pt-2 text-[11px]">
              <p className="text-slate-400">
                Runs bounded Verify → Diagnose → Patch → Re-verify iterations. Never commits, pushes, deploys, or deletes user data.
              </p>

              <div className="grid grid-cols-2 gap-2">
                <label className="flex flex-col gap-0.5 text-slate-400">
                  Max Iterations (1-5)
                  <input
                    type="number"
                    min={1}
                    max={5}
                    value={autonomousLimits.maxIterations}
                    onChange={(e) =>
                      setAutonomousLimits((prev) => ({
                        ...prev,
                        maxIterations: Number(e.target.value) || 1,
                      }))
                    }
                    className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-slate-200"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-slate-400">
                  Time Budget (sec)
                  <input
                    type="number"
                    min={15}
                    max={300}
                    value={Math.round(autonomousLimits.timeBudgetMs / 1000)}
                    onChange={(e) =>
                      setAutonomousLimits((prev) => ({
                        ...prev,
                        timeBudgetMs: (Number(e.target.value) || 60) * 1000,
                      }))
                    }
                    className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-slate-200"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-slate-400">
                  Max Patch Files
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={autonomousLimits.maxPatchFiles}
                    onChange={(e) =>
                      setAutonomousLimits((prev) => ({
                        ...prev,
                        maxPatchFiles: Number(e.target.value) || 1,
                      }))
                    }
                    className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-slate-200"
                  />
                </label>
                <label className="flex flex-col gap-0.5 text-slate-400">
                  Max Patch Lines
                  <input
                    type="number"
                    min={10}
                    max={500}
                    value={autonomousLimits.maxPatchLines}
                    onChange={(e) =>
                      setAutonomousLimits((prev) => ({
                        ...prev,
                        maxPatchLines: Number(e.target.value) || 50,
                      }))
                    }
                    className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-slate-200"
                  />
                </label>
              </div>

              <label className="flex items-center gap-2 text-slate-300">
                <input
                  type="checkbox"
                  checked={autonomousLimits.requireApprovalBeforeApply}
                  onChange={(e) =>
                    setAutonomousLimits((prev) => ({
                      ...prev,
                      requireApprovalBeforeApply: e.target.checked,
                    }))
                  }
                />
                Require explicit approval before applying each patch (recommended)
              </label>

              <div className="flex items-center gap-2">
                {isAutonomousRunning ? (
                  <button
                    type="button"
                    onClick={handleStopAutonomousDebug}
                    className="inline-flex items-center gap-1 rounded bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-500"
                  >
                    <Square className="h-3 w-3" />
                    Stop Autonomous Debug
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={!gatewayReachable}
                    onClick={() => void handleStartAutonomousDebug()}
                    className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
                  >
                    <Play className="h-3 w-3" />
                    Start Bounded Loop
                  </button>
                )}
              </div>

              {autonomousReport && (
                <div className="rounded border border-slate-800 bg-slate-950 p-2">
                  <div className="font-semibold text-slate-200">
                    Status: {autonomousReport.status}
                  </div>
                  <div className="mt-0.5 text-slate-300">
                    {autonomousReport.truthfulSummary}
                  </div>
                  {autonomousReport.iterations.length > 0 && (
                    <ul className="mt-1.5 space-y-1 border-t border-slate-800 pt-1.5 text-[10px] text-slate-400">
                      {autonomousReport.iterations.map((it) => (
                        <li key={it.iteration}>
                          #{it.iteration} [{it.outcome}]: {it.note}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Unified Diagnostics List */}
        <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-2.5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-slate-200">
              Diagnostics ({filteredDiagnostics.length})
            </span>
            <div className="flex items-center gap-1.5">
              <select
                aria-label="Filter diagnostics by severity"
                value={severityFilter}
                onChange={(e) =>
                  setSeverityFilter(e.target.value as DiagnosticSeverity | "all")
                }
                className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 text-[11px] text-slate-200"
              >
                <option value="all">All Severities</option>
                <option value="error">Errors ({counts.errors})</option>
                <option value="warning">Warnings ({counts.warnings})</option>
                <option value="info">Info ({counts.infos})</option>
              </select>
              <select
                aria-label="Filter diagnostics by category"
                value={categoryFilter}
                onChange={(e) =>
                  setCategoryFilter(e.target.value as DiagnosticCategory | "all")
                }
                className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 text-[11px] text-slate-200"
              >
                <option value="all">All Categories</option>
                {categories.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {filteredDiagnostics.length === 0 ? (
            <p className="text-[11px] text-slate-500">
              No diagnostics match the current filter.
            </p>
          ) : (
            <div className="space-y-1.5">
              {filteredDiagnostics.map((diag) => {
                const isExpanded = expandedDiagId === diag.id;
                return (
                  <div
                    key={diag.id}
                    className="rounded border border-slate-800 bg-slate-950/70 p-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedDiagId(isExpanded ? null : diag.id)
                        }
                        className="flex min-w-0 flex-1 items-start gap-1.5 text-left"
                      >
                        {diag.severity === "error" ? (
                          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                        ) : diag.severity === "warning" ? (
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                        ) : (
                          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-400" />
                        )}
                        <div className="min-w-0">
                          <div className="break-words text-[11px] text-slate-200">
                            {diag.message}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-500">
                            <span className="rounded bg-slate-800 px-1 py-0.5 uppercase text-slate-300">
                              {diag.category}
                            </span>
                            <span>{diag.source}</span>
                            {diag.occurrenceCount > 1 && (
                              <span className="rounded bg-slate-800 px-1 text-slate-300">
                                ×{diag.occurrenceCount}
                              </span>
                            )}
                          </div>
                        </div>
                      </button>

                      {diag.file && (
                        <button
                          type="button"
                          onClick={() => onJumpToFile(diag.file!, diag.line)}
                          className="inline-flex shrink-0 items-center gap-1 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-indigo-300 hover:bg-slate-800"
                        >
                          <FileCode2 className="h-3 w-3" />
                          {diag.file}
                          {diag.line ? `:${diag.line}` : ""}
                        </button>
                      )}
                    </div>

                    {isExpanded && (
                      <div className="mt-2 space-y-1.5 border-t border-slate-800 pt-2">
                        {diag.sourceContext && (
                          <pre className="overflow-auto rounded bg-slate-900 p-2 font-mono text-[10px] text-slate-300">
                            {diag.sourceContext.lines
                              .map(
                                (l) =>
                                  `${l.line === diag.sourceContext?.highlightLine ? ">" : " "} ${String(l.line).padStart(3, " ")} | ${l.text}`
                              )
                              .join("\n")}
                          </pre>
                        )}
                        {diag.stackTrace && (
                          <pre className="max-h-32 overflow-auto rounded bg-slate-900/80 p-2 font-mono text-[10px] text-rose-200/90">
                            {diag.stackTrace}
                          </pre>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
