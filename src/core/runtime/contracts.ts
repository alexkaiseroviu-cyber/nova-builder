export type RuntimeState =
  | "idle"
  | "preparing"
  | "starting"
  | "running"
  | "reloading"
  | "stopping"
  | "stopped"
  | "failed";

export type RuntimeAdapterId = "vite-react" | "static-web";

export type PreviewViewport = "desktop" | "mobile" | "full";

export type RuntimeDiagnosticSeverity = "error" | "warning" | "info";

export type RuntimeDiagnosticCategory =
  | "build"
  | "typescript"
  | "vite"
  | "runtime"
  | "promise"
  | "network"
  | "server"
  | "preview"
  | "dependency"
  | "lifecycle";

export type RuntimeDiagnosticSource =
  | "server"
  | "compiler"
  | "browser"
  | "lifecycle"
  | "preview";

export type RuntimeErrorCode =
  | "unsupported_project"
  | "invalid_config"
  | "invalid_path"
  | "invalid_transition"
  | "port_conflict"
  | "startup_timeout"
  | "missing_entry_point"
  | "missing_dependency"
  | "process_crashed"
  | "cancelled"
  | "runtime_limit_reached"
  | "gateway_unreachable"
  | "unknown";

export interface RuntimeStructuredError {
  code: RuntimeErrorCode;
  message: string;
  details?: string;
  retryable: boolean;
}

export interface RuntimeCapabilities {
  id: RuntimeAdapterId;
  name: string;
  description: string;
  supportsHotReload: boolean;
  supportsTypeScript: boolean;
  supportsReact: boolean;
  requiresDependencies: boolean;
}

export interface RuntimeCompatibilityReport {
  supported: boolean;
  adapterId: RuntimeAdapterId | null;
  framework: string;
  entryPoint: string | null;
  issues: string[];
  warnings: string[];
  requiresInstall: boolean;
}

export interface RuntimeConfig {
  adapterId?: RuntimeAdapterId;
  autoReload?: boolean;
  startupTimeoutMs?: number;
  port?: number;
}

export interface ProjectRuntimePreferences {
  adapterId?: RuntimeAdapterId;
  autoReload?: boolean;
  viewport?: PreviewViewport;
  lastRightPanel?: "preview" | "ai" | "split";
  consoleOpen?: boolean;
}

export interface RuntimeDiagnostic {
  id: string;
  timestamp: string;
  severity: RuntimeDiagnosticSeverity;
  category: RuntimeDiagnosticCategory;
  message: string;
  projectId: string;
  runtimeId: string | null;
  filePath?: string;
  line?: number;
  column?: number;
  stack?: string;
  source: RuntimeDiagnosticSource;
}

export interface RuntimeLogEntry {
  id: string;
  timestamp: string;
  stream: "stdout" | "stderr" | "system";
  message: string;
}

export interface RuntimeStatusSnapshot {
  runtimeId: string | null;
  projectId: string;
  adapterId: RuntimeAdapterId | null;
  state: RuntimeState;
  previewUrl: string | null;
  previewToken: string | null;
  port: number | null;
  pid: number | null;
  startedAt: string | null;
  updatedAt: string;
  error: RuntimeStructuredError | null;
  reloadCount: number;
  lastSyncedAt: string | null;
}

export interface RuntimeFileInput {
  path: string;
  content: string;
}

export interface RuntimeStartRequest {
  projectId: string;
  files: RuntimeFileInput[];
  config?: RuntimeConfig;
}

export interface RuntimeSyncFilesRequest {
  projectId: string;
  files: RuntimeFileInput[];
  deletedPaths?: string[];
}

export interface RuntimeBrowserDiagnosticInput {
  projectId: string;
  token: string;
  severity: RuntimeDiagnosticSeverity;
  category: RuntimeDiagnosticCategory;
  message: string;
  filePath?: string;
  line?: number;
  column?: number;
  stack?: string;
}

export interface RuntimeStatusPayload {
  status: RuntimeStatusSnapshot;
  logs: RuntimeLogEntry[];
  diagnostics: RuntimeDiagnostic[];
  capabilities: RuntimeCapabilities[];
}

export type RuntimeStreamEvent =
  | { type: "status"; status: RuntimeStatusSnapshot }
  | { type: "log"; log: RuntimeLogEntry }
  | { type: "diagnostic"; diagnostic: RuntimeDiagnostic }
  | { type: "reload"; timestamp: string; changedPaths: string[] }
  | { type: "heartbeat"; timestamp: string };

export function createIdleRuntimeStatus(projectId: string): RuntimeStatusSnapshot {
  return {
    runtimeId: null,
    projectId,
    adapterId: null,
    state: "idle",
    previewUrl: null,
    previewToken: null,
    port: null,
    pid: null,
    startedAt: null,
    updatedAt: new Date().toISOString(),
    error: null,
    reloadCount: 0,
    lastSyncedAt: null,
  };
}
