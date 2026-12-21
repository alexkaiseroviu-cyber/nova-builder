export type DiagnosticSeverity = "error" | "warning" | "info";

export type DiagnosticCategory =
  | "typescript"
  | "lint"
  | "vite"
  | "build"
  | "runtime"
  | "browser"
  | "network"
  | "api"
  | "database"
  | "migration"
  | "test"
  | "production_build"
  | "preview"
  | "dependency"
  | "unknown";

export type DiagnosticSource =
  | "tsc"
  | "eslint"
  | "vite"
  | "vitest"
  | "node_test"
  | "runtime"
  | "browser"
  | "backend"
  | "database"
  | "build"
  | "preview"
  | "dependency"
  | "custom";

export type DiagnosticStatus = "open" | "resolved" | "suppressed" | "unverified";

export interface SourceContextLine {
  line: number;
  text: string;
}

export interface SourceContextSnippet {
  filePath: string;
  startLine: number;
  endLine: number;
  highlightLine?: number;
  lines: SourceContextLine[];
}

export interface NormalizedDiagnostic {
  id: string;
  fingerprint: string;
  severity: DiagnosticSeverity;
  category: DiagnosticCategory;
  message: string;
  file?: string;
  line?: number;
  column?: number;
  stackTrace?: string;
  source: DiagnosticSource;
  timestamp: string;
  sourceContext?: SourceContextSnippet;
  relatedIds: string[];
  status: DiagnosticStatus;
  occurrenceCount: number;
  code?: string;
  checkId?: string;
}

export type VerificationCheckKind =
  | "typecheck"
  | "lint"
  | "test"
  | "build"
  | "production_build"
  | "runtime_startup"
  | "api_check"
  | "db_migration"
  | "smoke";

export type VerificationCheckStatus =
  | "passed"
  | "failed"
  | "skipped"
  | "timed_out"
  | "canceled"
  | "unverified";

export interface DetectedVerificationCheck {
  id: string;
  kind: VerificationCheckKind;
  label: string;
  description: string;
  available: boolean;
  reasonUnavailable?: string;
  commandPreview: string;
  estimatedTimeoutMs: number;
}

export interface VerificationTestCase {
  name: string;
  status: "passed" | "failed" | "skipped";
  durationMs?: number;
  file?: string;
  line?: number;
  errorMessage?: string;
  stackTrace?: string;
}

export interface VerificationTestSuite {
  name: string;
  file?: string;
  status: "passed" | "failed" | "skipped";
  passed: number;
  failed: number;
  skipped: number;
  tests: VerificationTestCase[];
}

export interface VerificationTestSummary {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  suites: VerificationTestSuite[];
}

export interface VerificationCheckResult {
  checkId: string;
  kind: VerificationCheckKind;
  label: string;
  status: VerificationCheckStatus;
  exitCode: number | null;
  durationMs: number;
  summary: string;
  stdout: string;
  stderr: string;
  diagnostics: NormalizedDiagnostic[];
  testSummary?: VerificationTestSummary;
  startedAt: string;
  finishedAt: string;
}

export type VerificationRunMode = "relevant" | "all" | "selected" | "failed_only";

export type VerificationOverallStatus =
  | "passed"
  | "failed"
  | "partial"
  | "canceled"
  | "unverified";

export interface VerificationRunCounts {
  passed: number;
  failed: number;
  skipped: number;
  timedOut: number;
  canceled: number;
  unverified: number;
}

export interface VerificationRunSummary {
  runId: string;
  projectId: string;
  mode: VerificationRunMode;
  overallStatus: VerificationOverallStatus;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  checks: VerificationCheckResult[];
  diagnostics: NormalizedDiagnostic[];
  counts: VerificationRunCounts;
}

export interface VerificationRunRequest {
  projectId: string;
  files: { path: string; content: string }[];
  mode?: VerificationRunMode;
  checkIds?: string[];
  changedFiles?: string[];
  diagnosticCategories?: DiagnosticCategory[];
  previousFailedCheckIds?: string[];
  timeoutMs?: number;
}

export interface VerificationActiveStatus {
  running: boolean;
  runId: string | null;
  projectId: string;
  startedAt: string | null;
  currentCheckId: string | null;
  completedChecks: number;
  totalChecks: number;
}

export type DiagnosisConfidence = "high" | "medium" | "low";

export interface ProposedFilePatch {
  path: string;
  action: "create" | "update" | "delete";
  content?: string;
  rationale: string;
}

export interface RootCauseDiagnosis {
  id: string;
  createdAt: string;
  providerId: string;
  model: string;
  rootCauseSummary: string;
  explanation: string;
  confidence: DiagnosisConfidence;
  evidence: string[];
  affectedFiles: string[];
  affectedSymbols: string[];
  rootDiagnosticIds: string[];
  cascadingDiagnosticIds: string[];
  proposedFixes: ProposedFilePatch[];
  warnings: string[];
  suggestedChecks: VerificationCheckKind[];
}

export interface FixFileSnapshot {
  path: string;
  existed: boolean;
  content: string | null;
  contentHash: string;
}

export interface FixApplyConflict {
  path: string;
  reason: string;
  expectedHash: string;
  currentHash: string | null;
}

export interface AppliedFixRecord {
  id: string;
  diagnosisId: string;
  appliedAt: string;
  summary: string;
  affectedPaths: string[];
  snapshots: FixFileSnapshot[];
  reverted: boolean;
  revertedAt?: string;
  verificationStatus: "unverified" | "passed" | "failed" | "partial";
}

export interface AutonomousDebugLimits {
  maxIterations: number;
  timeBudgetMs: number;
  maxPatchFiles: number;
  maxPatchLines: number;
  requireApprovalBeforeApply: boolean;
}

export type AutonomousIterationOutcome =
  | "fixed"
  | "progressed"
  | "stalled"
  | "patch_rejected_limits"
  | "no_fix_proposed"
  | "apply_conflict"
  | "awaiting_approval"
  | "canceled"
  | "failed";

export interface AutonomousDebugIteration {
  iteration: number;
  startedAt: string;
  finishedAt: string;
  initialErrorCount: number;
  finalErrorCount: number;
  diagnosis?: RootCauseDiagnosis;
  appliedFixId?: string;
  verification?: VerificationRunSummary;
  outcome: AutonomousIterationOutcome;
  note: string;
}

export type AutonomousDebugFinalStatus =
  | "passed"
  | "stopped_max_iterations"
  | "stopped_time_budget"
  | "stopped_stalled"
  | "stopped_limits"
  | "stopped_awaiting_approval"
  | "stopped_canceled"
  | "stopped_unverified"
  | "failed";

export interface AutonomousDebugReport {
  runId: string;
  status: AutonomousDebugFinalStatus;
  truthfulSummary: string;
  iterations: AutonomousDebugIteration[];
  appliedFixIds: string[];
  finalVerification?: VerificationRunSummary;
  startedAt: string;
  finishedAt: string;
}
