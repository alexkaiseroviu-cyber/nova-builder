import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  KeyRound,
  Link2,
  Play,
  RefreshCw,
  Sparkles,
  Table2,
} from "lucide-react";
import type {
  DatabaseInspectionPayload,
  DatabaseSamplePayload,
  MigrationPreview,
  RuntimeFileInput,
} from "../../core/runtime/contracts";
import type { RuntimeClient } from "../../core/runtime/runtimeClient";

interface DatabaseSchemaPanelProps {
  projectId: string;
  files: RuntimeFileInput[];
  gatewayReachable: boolean;
  runtimeClient: RuntimeClient;
  onJumpToFile: (filePath: string) => void;
  onRequestAiSchemaChange: (prompt: string) => void;
}

export function DatabaseSchemaPanel({
  projectId,
  files,
  gatewayReachable,
  runtimeClient,
  onJumpToFile,
  onRequestAiSchemaChange,
}: DatabaseSchemaPanelProps) {
  const [inspection, setInspection] = useState<DatabaseInspectionPayload | null>(null);
  const [preview, setPreview] = useState<MigrationPreview | null>(null);
  const [sample, setSample] = useState<DatabaseSamplePayload | null>(null);
  const [confirmDestructive, setConfirmDestructive] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dbEngine, setDbEngine] = useState<"sqlite" | "postgresql">("sqlite");
  const [pgConnectionString, setPgConnectionString] = useState("");
  const [pgPrompt, setPgPrompt] = useState<string | null>(null);
  const [pgHealth, setPgHealth] = useState<{
    ok: boolean;
    maskedTarget: string;
    serverVersion: string | null;
    databaseName: string | null;
    error: string | null;
  } | null>(null);

  const isPostgres = dbEngine === "postgresql";

  const postPostgres = useCallback(
    async <T,>(route: string, extra: Record<string, unknown> = {}): Promise<T> => {
      const connectionString = pgConnectionString.trim();
      const res = await fetch(route, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          files,
          ...(connectionString ? { connectionString } : {}),
          ...extra,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as T & { error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? ("PostgreSQL request failed (HTTP " + res.status + ")."));
      }
      return data;
    },
    [files, pgConnectionString]
  );

  const checkPostgresHealth = useCallback(async () => {
    if (!gatewayReachable) return null;
    const connectionString = pgConnectionString.trim();
    try {
      const res = await fetch("/api/database/postgres/health", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(connectionString ? { connectionString } : {}),
      });
      const data = (await res.json()) as {
        ok: boolean;
        maskedTarget: string;
        serverVersion: string | null;
        databaseName: string | null;
        error: string | null;
      };
      setPgHealth(data);
      return data;
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to check PostgreSQL status."
      );
      return null;
    }
  }, [gatewayReachable, pgConnectionString]);

  const loadSqlite = useCallback(async () => {
    if (!gatewayReachable) return;
    setIsLoading(true);
    setError(null);
    try {
      const [insp, prev] = await Promise.all([
        runtimeClient.inspectDatabase(projectId, files),
        runtimeClient.previewMigrations(projectId, files),
      ]);
      setInspection(insp);
      setPreview(prev);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to inspect SQLite database.");
    } finally {
      setIsLoading(false);
    }
  }, [files, gatewayReachable, projectId, runtimeClient]);

  const loadPostgres = useCallback(async () => {
    if (!gatewayReachable) return;
    setIsLoading(true);
    setError(null);
    setNotice(null);
    try {
      const health = await checkPostgresHealth();
      // No entered connection string and no server-side DATABASE_URL configured.
      if (!pgConnectionString.trim() && health && !health.ok && health.maskedTarget === "not configured") {
        setPgPrompt(
          "Enter a PostgreSQL connection string above (or set DATABASE_URL in the gateway .env), then click Inspect."
        );
        setInspection(null);
        setPreview(null);
        return;
      }
      setPgPrompt(null);
      const [insp, prev] = await Promise.all([
        postPostgres<DatabaseInspectionPayload>("/api/database/postgres/inspect"),
        postPostgres<MigrationPreview>("/api/database/postgres/migrations/preview"),
      ]);
      setInspection(insp);
      setPreview(prev);
    } catch (err) {
      setInspection(null);
      setPreview(null);
      setError(
        err instanceof Error ? err.message : "Failed to inspect PostgreSQL database."
      );
    } finally {
      setIsLoading(false);
    }
  }, [checkPostgresHealth, gatewayReachable, pgConnectionString, postPostgres]);

  const loadDatabase = isPostgres ? loadPostgres : loadSqlite;

  useEffect(() => {
    setInspection(null);
    setPreview(null);
    setSample(null);
    setConfirmDestructive(false);
    setError(null);
    setNotice(null);
    setPgPrompt(null);
    if (dbEngine === "sqlite") {
      void loadSqlite();
    } else {
      void checkPostgresHealth();
    }
    // Only re-run when the selected engine changes; explicit Refresh reloads otherwise.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dbEngine]);

  const handleApplyMigrations = async () => {
    if (!gatewayReachable || isApplying) return;
    if (preview?.hasDestructiveChanges && !confirmDestructive) {
      setError("Check the destructive migration confirmation box before applying.");
      return;
    }
    setIsApplying(true);
    setError(null);
    setNotice(null);
    try {
      if (isPostgres) {
        const result = await postPostgres<{
          applied: unknown[];
          inspection: DatabaseInspectionPayload;
        }>("/api/database/postgres/migrations/apply", {
          confirmDestructive,
        });
        setInspection(result.inspection);
        setConfirmDestructive(false);
        const nextPrev = await postPostgres<MigrationPreview>(
          "/api/database/postgres/migrations/preview"
        );
        setPreview(nextPrev);
        setNotice(
          result.applied.length > 0
            ? "Applied " + result.applied.length + " PostgreSQL migration(s) cleanly."
            : "All PostgreSQL migrations are already applied."
        );
        return;
      }
      const result = await runtimeClient.applyMigrations(
        projectId,
        files,
        confirmDestructive
      );
      setInspection(result.inspection);
      setConfirmDestructive(false);
      const nextPrev = await runtimeClient.previewMigrations(projectId, files);
      setPreview(nextPrev);
      setNotice(
        result.applied.length > 0
          ? "Applied " + result.applied.length + " migration(s) cleanly."
          : "All migrations are already applied."
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Migration failed.");
    } finally {
      setIsApplying(false);
    }
  };

  const handleViewSample = async (tableName: string) => {
    if (!gatewayReachable) return;
    setError(null);
    try {
      if (isPostgres) {
        const data = await postPostgres<DatabaseSamplePayload>(
          "/api/database/postgres/sample",
          { tableName, limit: 15 }
        );
        setSample(data);
        return;
      }
      const data = await runtimeClient.getTableSample(projectId, files, tableName, 15);
      setSample(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load sample rows.");
    }
  };

  return (
    <div className="flex h-full flex-col bg-slate-950 text-slate-200">
      <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900/70 px-3 py-2">
        <div className="flex items-center gap-2">
          <Database className="h-4 w-4 text-emerald-400" />
          <select
            aria-label="Database engine"
            value={dbEngine}
            onChange={(e) => setDbEngine(e.target.value as "sqlite" | "postgresql")}
            className="ml-1 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[11px] text-slate-200"
          >
            <option value="sqlite">SQLite (Local)</option>
            <option value="postgresql">PostgreSQL</option>
          </select>
          <span className="text-xs font-semibold text-white">
            {isPostgres ? "PostgreSQL Database" : "SQLite Database"}
          </span>
          {inspection && (
            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
              {inspection.tables.length} table{inspection.tables.length === 1 ? "" : "s"}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={!gatewayReachable || isLoading}
            onClick={() => void loadDatabase()}
            className="rounded border border-slate-700 bg-slate-900 p-1 text-slate-300 hover:bg-slate-800 disabled:opacity-50"
            title={isPostgres ? "Refresh PostgreSQL schema" : "Refresh schema"}
            aria-label={isPostgres ? "Refresh PostgreSQL schema" : "Refresh schema"}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? "animate-spin" : ""}`} />
          </button>
          <button
            type="button"
            onClick={() =>
              onRequestAiSchemaChange(
                "Create a new idempotent SQL migration under database/migrations/ adding a new table or column with proper foreign keys and indexes, and update backend routes and shared types accordingly."
              )
            }
            className="inline-flex items-center gap-1 rounded bg-indigo-600/90 px-2 py-1 text-[11px] font-medium text-white hover:bg-indigo-500"
          >
            <Sparkles className="h-3 w-3" />
            AI Schema
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        {!gatewayReachable && (
          <div className="rounded-lg border border-amber-500/40 bg-amber-950/30 p-2.5 text-xs text-amber-200">
            Start the local gateway (<code className="font-mono">npm run dev:all</code>) to inspect and migrate {isPostgres ? "PostgreSQL" : "SQLite"} databases.
          </div>
        )}

        {dbEngine === "postgresql" && (
        <div className="mb-3 rounded-lg border border-slate-800 bg-slate-900/70 p-2.5 text-[11px]">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-white">PostgreSQL Connection</span>
            <span
              className={
                "rounded px-1.5 py-0.5 text-[10px] font-medium " +
                (pgHealth?.ok
                  ? "bg-emerald-950 text-emerald-300"
                  : "bg-amber-950 text-amber-300")
              }
            >
              {pgHealth?.ok ? "Connected" : "Not Connected"}
            </span>
          </div>
          <div className="mt-2 flex items-center gap-1.5">
            <input
              type="password"
              aria-label="PostgreSQL connection string"
              autoComplete="off"
              spellCheck={false}
              placeholder="postgresql://user:password@host:5432/database (optional if gateway DATABASE_URL is set)"
              value={pgConnectionString}
              onChange={(e) => setPgConnectionString(e.target.value)}
              className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-slate-200"
            />
            <button
              type="button"
              disabled={!gatewayReachable || isLoading}
              onClick={() => void loadPostgres()}
              className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-800 disabled:opacity-50"
            >
              Inspect
            </button>
          </div>
          {pgPrompt && <div className="mt-1 text-amber-300">{pgPrompt}</div>}
          <div className="mt-1 text-slate-300">
            Target: <code>{pgHealth?.maskedTarget ?? "Configure DATABASE_URL in gateway .env"}</code>
          </div>
          {pgHealth?.serverVersion && (
            <div className="mt-0.5 text-emerald-300">
              {pgHealth.serverVersion} ({pgHealth.databaseName})
            </div>
          )}
          {pgHealth?.error && (
            <div className="mt-1 text-amber-300">{pgHealth.error}</div>
          )}
          <p className="mt-1.5 text-[10px] text-slate-400">
            Enter a connection string for this session, or set <code>DATABASE_URL=postgresql://user:pass@host:5432/db</code> in your local gateway <code>.env</code>. Entered credentials stay in memory only and are never stored in browser storage or exported.
          </p>
        </div>
      )}
      {error && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-950/50 p-2.5 text-xs text-rose-200">
            {error}
          </div>
        )}

        {notice && (
          <div className="rounded-lg border border-emerald-500/40 bg-emerald-950/40 p-2.5 text-xs text-emerald-200">
            {notice}
          </div>
        )}

        {/* Migrations Section */}
        <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
              Migrations ({inspection?.status.appliedMigrations ?? 0} applied ·{" "}
              {inspection?.status.pendingMigrations ?? 0} pending)
            </span>
            <button
              type="button"
              disabled={
                !gatewayReachable ||
                isApplying ||
                (preview?.pending.length ?? 0) === 0
              }
              onClick={() => void handleApplyMigrations()}
              className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Play className="h-3 w-3" />
              {isApplying ? "Applying..." : "Apply Pending"}
            </button>
          </div>

          {preview?.hasDestructiveChanges && (
            <div className="mb-2 rounded border border-amber-500/40 bg-amber-950/40 p-2 text-xs text-amber-200">
              <div className="flex items-center gap-1.5 font-semibold">
                <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
                Destructive SQL detected
              </div>
              <ul className="mt-1 list-disc pl-4 text-[11px]">
                {preview.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
              <label className="mt-2 flex items-center gap-2 text-[11px] text-amber-100">
                <input
                  type="checkbox"
                  checked={confirmDestructive}
                  onChange={(e) => setConfirmDestructive(e.target.checked)}
                />
                I understand and confirm running destructive migrations.
              </label>
            </div>
          )}

          {inspection && inspection.migrations.length > 0 ? (
            <ul className="space-y-1">
              {inspection.migrations.map((m) => (
                <li
                  key={m.id}
                  className="flex items-center justify-between gap-2 rounded border border-slate-800 bg-slate-950/70 px-2 py-1.5 text-xs"
                >
                  <button
                    type="button"
                    onClick={() => onJumpToFile(m.filePath)}
                    className="truncate font-mono text-slate-200 hover:text-indigo-300"
                  >
                    {m.name}
                  </button>
                  <div className="flex items-center gap-1.5">
                    {m.hasRollback && (
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                        @down
                      </span>
                    )}
                    <span
                      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                        m.status === "applied"
                          ? "bg-emerald-500/15 text-emerald-300"
                          : "bg-amber-500/15 text-amber-300"
                      }`}
                    >
                      {m.status === "applied" && <CheckCircle2 className="h-2.5 w-2.5" />}
                      {m.status}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-slate-400">
              No SQL migrations found under <code className="font-mono">database/migrations/</code>.
            </p>
          )}
        </div>

        {/* Tables Section */}
        <div>
          <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
            Schema Tables
          </div>
          {!inspection || inspection.tables.length === 0 ? (
            <p className="rounded-lg border border-dashed border-slate-800 p-3 text-xs text-slate-400">
              {isPostgres
                ? "No PostgreSQL tables loaded yet. Click Inspect after entering a connection string."
                : "No SQLite tables created yet. Apply migrations or start the Full-Stack runtime."}
            </p>
          ) : (
            <div className="space-y-2">
              {inspection.tables.map((table) => (
                <div
                  key={table.name}
                  className="rounded-lg border border-slate-800 bg-slate-900/50 p-2.5"
                >
                  <div className="mb-1.5 flex items-center justify-between">
                    <div className="flex items-center gap-1.5">
                      <Table2 className="h-3.5 w-3.5 text-indigo-400" />
                      <span className="font-mono text-xs font-semibold text-white">
                        {table.name}
                      </span>
                      <span className="text-[10px] text-slate-400">
                        ({table.rowCount} row{table.rowCount === 1 ? "" : "s"})
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleViewSample(table.name)}
                      className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-[10px] text-slate-300 hover:bg-slate-800"
                    >
                      Sample Rows
                    </button>
                  </div>

                  <ul className="space-y-0.5 font-mono text-[11px]">
                    {table.columns.map((col) => (
                      <li key={col.name} className="flex items-center justify-between text-slate-300">
                        <span className="flex items-center gap-1">
                          {col.primaryKey && (
                            <KeyRound className="h-2.5 w-2.5 text-amber-400" />
                          )}
                          {col.name}
                        </span>
                        <span className="text-slate-500">
                          {col.type}
                          {col.notNull ? " NOT NULL" : ""}
                        </span>
                      </li>
                    ))}
                  </ul>

                  {table.foreignKeys.length > 0 && (
                    <div className="mt-1.5 border-t border-slate-800 pt-1.5 text-[10px] text-slate-400">
                      {table.foreignKeys.map((fk, idx) => (
                        <div key={idx} className="flex items-center gap-1 font-mono">
                          <Link2 className="h-2.5 w-2.5 text-indigo-400" />
                          {fk.fromColumn} → {fk.table}.{fk.toColumn}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Sample Rows Viewer */}
        {sample && (
          <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="font-mono text-xs font-semibold text-white">
                Sample: {sample.tableName} ({sample.rows.length}/{sample.totalRows})
              </span>
              <button
                type="button"
                onClick={() => setSample(null)}
                className="text-[11px] text-slate-400 hover:text-white"
              >
                Close
              </button>
            </div>
            {sample.rows.length === 0 ? (
              <p className="text-xs text-slate-400">Table has no rows yet.</p>
            ) : (
              <div className="max-h-48 overflow-auto">
                <table className="w-full border-collapse font-mono text-[10px]">
                  <thead>
                    <tr className="border-b border-slate-800 text-left text-slate-400">
                      {sample.columns.map((c) => (
                        <th key={c} className="px-1.5 py-1">
                          {c}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {sample.rows.map((row, rIdx) => (
                      <tr key={rIdx} className="border-b border-slate-800/50 text-slate-200">
                        {sample.columns.map((c) => (
                          <td key={c} className="max-w-[140px] truncate px-1.5 py-1">
                            {String(row[c] ?? "")}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
