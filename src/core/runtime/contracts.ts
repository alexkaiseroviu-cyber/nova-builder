export type RuntimeState =
  | "idle"
  | "preparing"
  | "starting"
  | "running"
  | "reloading"
  | "stopping"
  | "stopped"
  | "failed";

export type RuntimeAdapterId =
  | "vite-react"
  | "static-web"
  | "node-api"
  | "fullstack-react-node";

export type RuntimeMode = "frontend" | "backend" | "fullstack";

export type RuntimeServiceType =
  | "frontend"
  | "backend"
  | "database"
  | "dependency"
  | "proxy";

export type PreviewViewport = "desktop" | "tablet" | "mobile" | "full";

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
  | "lifecycle"
  | "api"
  | "database"
  | "migration"
  | "auth"
  | "proxy"
  | "env";

export type RuntimeDiagnosticSource =
  | "server"
  | "compiler"
  | "browser"
  | "lifecycle"
  | "preview"
  | "backend"
  | "database"
  | "proxy"
  | "dependency";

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
  | "database_error"
  | "migration_error"
  | "proxy_error"
  | "dependency_install_failed"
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
  supportsBackend?: boolean;
  supportsDatabase?: boolean;
  requiresDependencies: boolean;
}

export interface ApiRouteDescriptor {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS" | "HEAD";
  path: string;
  description?: string;
  requiresAuth?: boolean;
  sourceFile?: string;
}

export interface DatabaseColumnInfo {
  name: string;
  type: string;
  notNull: boolean;
  defaultValue: string | null;
  primaryKey: boolean;
}

export interface DatabaseForeignKeyInfo {
  table: string;
  fromColumn: string;
  toColumn: string;
  onUpdate?: string;
  onDelete?: string;
}

export interface DatabaseIndexInfo {
  name: string;
  unique: boolean;
  columns: string[];
}

export interface DatabaseTableInfo {
  name: string;
  columns: DatabaseColumnInfo[];
  foreignKeys: DatabaseForeignKeyInfo[];
  indexes: DatabaseIndexInfo[];
  rowCount: number;
}

export interface MigrationRecord {
  id: string;
  name: string;
  filePath: string;
  checksum: string;
  appliedAt: string | null;
  status: "applied" | "pending" | "failed";
  hasRollback: boolean;
  isDestructive: boolean;
  warnings: string[];
  errorMessage?: string;
}

export interface MigrationPreview {
  pending: MigrationRecord[];
  applied: MigrationRecord[];
  hasDestructiveChanges: boolean;
  warnings: string[];
}

export interface DatabaseStatusSummary {
  adapter: "sqlite" | "postgresql";
  connected: boolean;
  databaseFile: string | null;
  tableCount: number;
  appliedMigrations: number;
  pendingMigrations: number;
  error?: string | null;
}

export interface DatabaseInspectionPayload {
  status: DatabaseStatusSummary;
  tables: DatabaseTableInfo[];
  migrations: MigrationRecord[];
}

export interface DatabaseSamplePayload {
  tableName: string;
  columns: string[];
  rows: Record<string, unknown>[];
  totalRows: number;
  truncated: boolean;
}

export interface DependencySpec {
  name: string;
  version: string;
  section: "dependencies" | "devDependencies";
  reason: string;
  alreadyInstalled: boolean;
}

export interface DependencyInstallPlan {
  projectId: string;
  packageManager: "npm";
  packages: DependencySpec[];
  warnings: string[];
  lifecycleScriptsBlocked: boolean;
  requiresApproval: boolean;
}

export type DependencyInstallState =
  | "idle"
  | "installing"
  | "succeeded"
  | "failed"
  | "cancelled";

export interface DependencyInstallResult {
  state: DependencyInstallState;
  packageManager: "npm";
  installedPackages: string[];
  lockfileUpdated: boolean;
  lifecycleScriptsIgnored: boolean;
  output: string;
  error?: string;
  durationMs: number;
}

export interface ProjectEnvVariable {
  key: string;
  defaultValue: string;
  scope: "frontend-public" | "backend-private";
  required: boolean;
  isSecret: boolean;
  description?: string;
}

export interface ProjectEnvValidationReport {
  variables: ProjectEnvVariable[];
  missingRequired: string[];
  warnings: string[];
}

export interface RuntimeCompatibilityReport {
  supported: boolean;
  adapterId: RuntimeAdapterId | null;
  framework: string;
  entryPoint: string | null;
  issues: string[];
  warnings: string[];
  requiresInstall: boolean;
  // Phase 6 full-stack capability detection
  hasFrontend?: boolean;
  hasBackend?: boolean;
  hasDatabase?: boolean;
  hasAuth?: boolean;
  frontendRoot?: string | null;
  backendEntry?: string | null;
  migrationFiles?: string[];
  detectedRoutes?: ApiRouteDescriptor[];
  requiredEnvVars?: ProjectEnvVariable[];
}

export interface RuntimeConfig {
  adapterId?: RuntimeAdapterId;
  mode?: RuntimeMode;
  autoReload?: boolean;
  startupTimeoutMs?: number;
  port?: number;
  backendPort?: number;
  envVars?: Record<string, string>;
}

export interface ProjectRuntimePreferences {
  adapterId?: RuntimeAdapterId;
  mode?: RuntimeMode;
  autoReload?: boolean;
  viewport?: PreviewViewport;
  lastRightPanel?: "preview" | "ai" | "split" | "api" | "database" | "env" | "build" | "deploy" | "visual" | "git" | "debug";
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
  serviceType?: RuntimeServiceType;
  filePath?: string;
  line?: number;
  column?: number;
  method?: string;
  route?: string;
  errorCode?: string;
  correlationId?: string;
  stack?: string;
  source: RuntimeDiagnosticSource;
}

export interface RuntimeLogEntry {
  id: string;
  timestamp: string;
  stream: "stdout" | "stderr" | "system";
  serviceType?: RuntimeServiceType;
  message: string;
}

export interface ServiceRuntimeStatus {
  state: RuntimeState;
  port: number | null;
  pid: number | null;
  url: string | null;
  healthUrl: string | null;
  startedAt: string | null;
  error: RuntimeStructuredError | null;
  reloadCount: number;
}

export interface RuntimeStatusSnapshot {
  runtimeId: string | null;
  projectId: string;
  adapterId: RuntimeAdapterId | null;
  mode?: RuntimeMode;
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
  // Phase 6 full-stack status fields
  frontend?: ServiceRuntimeStatus | null;
  backend?: ServiceRuntimeStatus | null;
  apiBasePath?: string | null;
  database?: DatabaseStatusSummary | null;
  routes?: ApiRouteDescriptor[];
  dependencyInstallState?: DependencyInstallState;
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

export interface ApiTestRequest {
  projectId: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  headers?: Record<string, string>;
  body?: string;
  viaProxy?: boolean;
}

export interface ApiTestResponse {
  ok: boolean;
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: string;
  durationMs: number;
  targetUrl: string;
  correlationId?: string;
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
    mode: "frontend",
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
    frontend: null,
    backend: null,
    apiBasePath: null,
    database: null,
    routes: [],
    dependencyInstallState: "idle",
  };
}
