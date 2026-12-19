import { useMemo, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  Info,
  Sparkles,
  Terminal,
  Trash2,
} from "lucide-react";
import type {
  RuntimeDiagnostic,
  RuntimeDiagnosticSeverity,
  RuntimeLogEntry,
  RuntimeStatusSnapshot,
} from "../../core/runtime/contracts";

type ConsoleTab = "diagnostics" | "logs";
type SeverityFilter = "all" | RuntimeDiagnosticSeverity;
type ServiceFilter = "all" | "frontend" | "backend" | "api" | "database" | "dependency";

interface DiagnosticsConsolePanelProps {
  status: RuntimeStatusSnapshot;
  diagnostics: RuntimeDiagnostic[];
  logs: RuntimeLogEntry[];
  onClear: () => void;
  onJumpToLocation: (filePath: string, line: number, column?: number) => void;
  onFixWithAI: (diagnostics: RuntimeDiagnostic[]) => void;
}

export function DiagnosticsConsolePanel({
  status,
  diagnostics,
  logs,
  onClear,
  onJumpToLocation,
  onFixWithAI,
}: DiagnosticsConsolePanelProps) {
  const [tab, setTab] = useState<ConsoleTab>("diagnostics");
  const [severityFilter, setSeverityFilter] = useState<SeverityFilter>("all");
  const [serviceFilter, setServiceFilter] = useState<ServiceFilter>("all");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const errorCount = useMemo(
    () => diagnostics.filter((d) => d.severity === "error").length,
    [diagnostics]
  );
  const warningCount = useMemo(
    () => diagnostics.filter((d) => d.severity === "warning").length,
    [diagnostics]
  );

  const filteredDiagnostics = useMemo(() => {
    return diagnostics.filter((d) => {
      if (severityFilter !== "all" && d.severity !== severityFilter) return false;
      if (serviceFilter === "all") return true;
      if (serviceFilter === "frontend") {
        return d.serviceType === "frontend" || d.source === "browser" || (!d.serviceType && d.category !== "database" && d.category !== "migration" && d.category !== "api" && d.category !== "dependency");
      }
      if (serviceFilter === "backend") {
        return d.serviceType === "backend" || d.source === "backend" || d.serviceType === "proxy";
      }
      if (serviceFilter === "api") {
        return d.category === "api" || d.category === "auth" || d.category === "proxy";
      }
      if (serviceFilter === "database") {
        return d.serviceType === "database" || d.category === "database" || d.category === "migration";
      }
      if (serviceFilter === "dependency") {
        return d.serviceType === "dependency" || d.category === "dependency";
      }
      return true;
    });
  }, [diagnostics, severityFilter, serviceFilter]);

  const handleCopy = async (diag: RuntimeDiagnostic) => {
    const loc = diag.filePath
      ? " (" + diag.filePath + (diag.line ? ":" + diag.line : "") + (diag.column ? ":" + diag.column : "") + ")"
      : "";
    const text =
      "[" + diag.severity.toUpperCase() + " / " + diag.category + "]" + loc + ": " + diag.message +
      (diag.stack ? "\n" + diag.stack : "");
    try {
      await navigator.clipboard?.writeText(text);
      setCopiedId(diag.id);
      setTimeout(() => setCopiedId((cur) => (cur === diag.id ? null : cur)), 1500);
    } catch {
      // Clipboard unavailable
    }
  };

  const tabBtnClass = (active: boolean) =>
    "inline-flex items-center gap-1.5 rounded px-2 py-1 text-xs font-medium transition " +
    (active ? "bg-slate-800 text-slate-100" : "text-slate-400 hover:text-slate-200");

  return (
    <section
      aria-label="Runtime Console and Diagnostics"
      className="flex h-52 shrink-0 flex-col border-t border-slate-800 bg-slate-950"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/70 px-3 py-1.5">
        <div className="flex items-center gap-2">
          <div role="tablist" aria-label="Console tabs" className="flex items-center gap-1">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "diagnostics"}
              onClick={() => setTab("diagnostics")}
              className={tabBtnClass(tab === "diagnostics")}
            >
              <AlertCircle className="h-3.5 w-3.5 text-rose-400" />
              Diagnostics
              <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                {diagnostics.length}
              </span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "logs"}
              onClick={() => setTab("logs")}
              className={tabBtnClass(tab === "logs")}
            >
              <Terminal className="h-3.5 w-3.5 text-indigo-400" />
              Console Logs
              <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                {logs.length}
              </span>
            </button>
          </div>

          {tab === "diagnostics" && (
            <div className="flex flex-wrap items-center gap-1 border-l border-slate-800 pl-2">
              {(["all", "error", "warning", "info"] as const).map((level) => (
                <button
                  key={level}
                  type="button"
                  onClick={() => setSeverityFilter(level)}
                  className={
                    "rounded px-1.5 py-0.5 text-[11px] capitalize transition " +
                    (severityFilter === level
                      ? "bg-indigo-600/30 text-indigo-200"
                      : "text-slate-400 hover:text-slate-200")
                  }
                >
                  {level}
                  {level === "error" && errorCount > 0 ? " (" + errorCount + ")" : ""}
                  {level === "warning" && warningCount > 0 ? " (" + warningCount + ")" : ""}
                </button>
              ))}
              <span className="mx-1 text-slate-700">|</span>
              {(["all", "frontend", "backend", "api", "database", "dependency"] as const).map((svc) => (
                <button
                  key={svc}
                  type="button"
                  onClick={() => setServiceFilter(svc)}
                  className={
                    "rounded px-1.5 py-0.5 text-[10px] capitalize transition " +
                    (serviceFilter === svc
                      ? "bg-emerald-600/25 text-emerald-200"
                      : "text-slate-400 hover:text-slate-200")
                  }
                >
                  {svc === "all" ? "All Services" : svc}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <span className="hidden text-[11px] text-slate-400 sm:inline">
            Status: <strong className="text-slate-200">{status.state}</strong>
            {status.port ? " • 127.0.0.1:" + status.port : ""}
            {status.reloadCount > 0 ? " • " + status.reloadCount + " reload(s)" : ""}
          </span>

          {errorCount > 0 && (
            <button
              type="button"
              onClick={() =>
                onFixWithAI(diagnostics.filter((d) => d.severity === "error"))
              }
              className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] font-medium text-white transition hover:bg-indigo-500"
            >
              <Sparkles className="h-3 w-3" />
              Fix with AI ({errorCount})
            </button>
          )}

          <button
            type="button"
            onClick={onClear}
            title="Clear logs and diagnostics"
            className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-300 transition hover:bg-slate-700"
          >
            <Trash2 className="h-3 w-3" />
            Clear
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2 font-mono text-xs">
        {tab === "diagnostics" ? (
          filteredDiagnostics.length === 0 ? (
            <div className="flex h-full items-center justify-center text-slate-500">
              No runtime diagnostics recorded.
            </div>
          ) : (
            <ul className="space-y-1.5">
              {filteredDiagnostics.map((diag) => {
                const isExpanded = expandedId === diag.id;
                const rowClass =
                  "rounded-md border px-2.5 py-1.5 " +
                  (diag.severity === "error"
                    ? "border-rose-500/30 bg-rose-500/5"
                    : diag.severity === "warning"
                      ? "border-amber-500/30 bg-amber-500/5"
                      : "border-slate-800 bg-slate-900/50");
                return (
                  <li key={diag.id} className={rowClass}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-start gap-2">
                        {diag.severity === "error" ? (
                          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                        ) : diag.severity === "warning" ? (
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                        ) : (
                          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-400" />
                        )}

                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase text-slate-300">
                              {diag.category}
                            </span>
                            <span className="text-[10px] text-slate-500">
                              {diag.source}
                            </span>
                            {diag.filePath && (
                              <button
                                type="button"
                                onClick={() =>
                                  onJumpToLocation(
                                    diag.filePath!,
                                    diag.line ?? 1,
                                    diag.column
                                  )
                                }
                                className="inline-flex items-center gap-1 rounded bg-indigo-500/15 px-1.5 py-0.5 text-[11px] text-indigo-300 hover:bg-indigo-500/25"
                              >
                                <FileCode2 className="h-3 w-3" />
                                {diag.filePath}
                                {diag.line ? ":" + diag.line : ""}
                                {diag.column ? ":" + diag.column : ""}
                              </button>
                            )}
                          </div>
                          <p className="mt-1 break-words text-slate-200">
                            {diag.message}
                          </p>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => onFixWithAI([diag])}
                          title="Send this diagnostic to AI Builder for repair"
                          className="inline-flex items-center gap-1 rounded bg-indigo-600/20 px-1.5 py-0.5 text-[10px] text-indigo-300 hover:bg-indigo-600/40"
                        >
                          <Sparkles className="h-3 w-3" />
                          Fix
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleCopy(diag)}
                          title="Copy diagnostic details"
                          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                        >
                          {copiedId === diag.id ? (
                            <Check className="h-3 w-3 text-emerald-400" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                        </button>
                        {diag.stack && (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedId(isExpanded ? null : diag.id)
                            }
                            title="Toggle stack trace"
                            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                          >
                            {isExpanded ? (
                              <ChevronDown className="h-3 w-3" />
                            ) : (
                              <ChevronRight className="h-3 w-3" />
                            )}
                          </button>
                        )}
                      </div>
                    </div>

                    {isExpanded && diag.stack && (
                      <pre className="mt-2 overflow-x-auto rounded bg-slate-950 p-2 text-[11px] text-slate-400">
                        {diag.stack}
                      </pre>
                    )}
                  </li>
                );
              })}
            </ul>
          )
        ) : logs.length === 0 ? (
          <div className="flex h-full items-center justify-center text-slate-500">
            No server logs yet. Click Run to start the local runtime.
          </div>
        ) : (
          <ul className="space-y-1">
            {logs.map((entry) => {
              const badgeClass =
                "shrink-0 rounded px-1 text-[10px] uppercase " +
                (entry.stream === "stderr"
                  ? "bg-rose-500/15 text-rose-300"
                  : entry.stream === "system"
                    ? "bg-indigo-500/15 text-indigo-300"
                    : "bg-slate-800 text-slate-300");
              return (
                <li key={entry.id} className="flex gap-2 leading-relaxed">
                  <span className="shrink-0 text-[10px] text-slate-500">
                    {new Date(entry.timestamp).toLocaleTimeString()}
                  </span>
                  <span className={badgeClass}>{entry.stream}</span>
                  <span className="break-all text-slate-200">{entry.message}</span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
