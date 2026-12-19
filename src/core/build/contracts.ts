import type {
  RuntimeAdapterId,
  RuntimeDiagnostic,
  RuntimeFileInput,
  RuntimeLogEntry,
} from "../runtime/contracts.js";

export type ProductionBuildState =
  | "idle"
  | "preparing"
  | "building"
  | "succeeded"
  | "failed"
  | "cancelled";

export type ProductionBuildTarget = "frontend" | "backend" | "fullstack";

export interface ProductionBuildConfig {
  target: ProductionBuildTarget;
  minify?: boolean;
  sourcemap?: boolean;
  nodeEnv?: "production" | "staging";
  publicEnv?: Record<string, string>;
}

export interface BuildArtifactEntry {
  relativePath: string;
  sizeBytes: number;
  sha256: string;
  target: "frontend" | "backend";
}

export interface ProductionBuildRecord {
  buildId: string;
  projectId: string;
  projectName: string;
  runtimeKind: RuntimeAdapterId | null;
  target: ProductionBuildTarget;
  state: ProductionBuildState;
  startedAt: string;
  completedAt: string | null;
  durationMs: number;
  exitCode: number | null;
  artifactDir: string | null;
  artifacts: BuildArtifactEntry[];
  totalArtifactBytes: number;
  logs: RuntimeLogEntry[];
  diagnostics: RuntimeDiagnostic[];
  errorSummary: string | null;
}

export interface StartBuildRequest {
  projectId: string;
  projectName: string;
  files: RuntimeFileInput[];
  config: ProductionBuildConfig;
}

export interface BuildHistoryResponse {
  projectId: string;
  activeBuild: ProductionBuildRecord | null;
  history: ProductionBuildRecord[];
}

export interface BuildValidationResult {
  valid: boolean;
  runtimeKind: RuntimeAdapterId | null;
  supportedTargets: ProductionBuildTarget[];
  issues: string[];
  warnings: string[];
}

export const ALLOWED_BUILD_TRANSITIONS: Readonly<
  Record<ProductionBuildState, readonly ProductionBuildState[]>
> = {
  idle: ["preparing"],
  preparing: ["building", "failed", "cancelled"],
  building: ["succeeded", "failed", "cancelled"],
  succeeded: ["preparing", "idle"],
  failed: ["preparing", "idle"],
  cancelled: ["preparing", "idle"],
};

export function canTransitionBuildState(
  from: ProductionBuildState,
  to: ProductionBuildState
): boolean {
  return ALLOWED_BUILD_TRANSITIONS[from].includes(to);
}

export function isTerminalBuildState(state: ProductionBuildState): boolean {
  return state === "succeeded" || state === "failed" || state === "cancelled";
}
