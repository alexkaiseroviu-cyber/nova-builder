import { useCallback, useEffect, useMemo, useState, type RefObject } from "react";
import { SandboxGatewayClient } from "../../core/sandbox/sandboxClient";
import type { SandboxBackendKind, SandboxCapabilities, SandboxInstanceSnapshot } from "../../core/sandbox/contracts";
import {
  AlertTriangle,
  ExternalLink,
  Loader2,
  Maximize2,
  Monitor,
  Play,
  RefreshCw,
  RotateCw,
  ServerOff,
  MousePointerClick,
  Smartphone,
  Sparkles,
  Square,
  Tablet,
} from "lucide-react";
import type {
  PreviewViewport,
  RuntimeCompatibilityReport,
  RuntimeDiagnostic,
  RuntimeStatusSnapshot,
} from "../../core/runtime/contracts";
import { validatePreviewUrl } from "../../core/runtime/previewUrl";
import { IosSimulatorPreview } from "./IosSimulatorPreview";
import type { PreviewToHostVisualMessage } from "../../core/visual-editor/contracts";
import { validatePreviewVisualMessage } from "../../core/visual-editor/previewBridge";

export interface BrowserDiagnosticPayload {
  severity: RuntimeDiagnostic["severity"];
  category: RuntimeDiagnostic["category"];
  message: string;
  filePath?: string;
  line?: number;
  column?: number;
  stack?: string;
}

interface LivePreviewPanelProps {
  iframeRef?: RefObject<HTMLIFrameElement | null>;
  status: RuntimeStatusSnapshot;
  compatibility: RuntimeCompatibilityReport;
  gatewayReachable: boolean;
  viewport: PreviewViewport;
  isBusy: boolean;
  errorDiagnostics: RuntimeDiagnostic[];
  onViewportChange: (viewport: PreviewViewport) => void;
  onStart: (mode?: "frontend" | "backend" | "fullstack") => void;
  onStop: () => void;
  onRestart: () => void;
  onRestartService?: (service: "frontend" | "backend") => void;
  onBrowserDiagnostic: (payload: BrowserDiagnosticPayload) => void;
  onFixWithAI?: (diagnostics: RuntimeDiagnostic[]) => void;
  onVisualMessage?: (message: PreviewToHostVisualMessage) => void;
  onOpenVisualEditor?: () => void;
  projectId?: string;
}

export function LivePreviewPanel({
  iframeRef,
  status,
  compatibility,
  gatewayReachable,
  viewport,
  isBusy,
  errorDiagnostics,
  onViewportChange,
  onStart,
  onStop,
  onRestart,
  onRestartService,
  onBrowserDiagnostic,
  onFixWithAI,
  onVisualMessage,
  onOpenVisualEditor,
  projectId,
}: LivePreviewPanelProps) {
  const sandboxClient = useMemo(() => new SandboxGatewayClient(), []);
  const [sandboxCaps, setSandboxCaps] = useState<SandboxCapabilities | null>(null);
  const [selectedBackend, setSelectedBackend] = useState<SandboxBackendKind>("local-process");
  const [sandboxStatus, setSandboxStatus] = useState<SandboxInstanceSnapshot | null>(null);
  const [sandboxNotice, setSandboxNotice] = useState<string | null>(null);

  const refreshSandboxInfo = useCallback(async () => {
    if (!gatewayReachable) return;
    try {
      const caps = await sandboxClient.getCapabilities();
      setSandboxCaps(caps);
      if (projectId) {
        const inst = await sandboxClient.getStatus(projectId).catch(() => null);
        setSandboxStatus(inst);
      }
    } catch {
      // Gateway offline or sandbox route unavailable
    }
  }, [gatewayReachable, projectId, sandboxClient]);

  useEffect(() => {
    void refreshSandboxInfo();
  }, [refreshSandboxInfo]);

  const handleCleanupStaleSandboxes = async () => {
    if (!gatewayReachable) return;
    try {
      const rep = await sandboxClient.cleanupStale();
      setSandboxNotice(
        `Cleaned ${rep.removedContainers.length} container(s), ${rep.removedNetworks.length} network(s).`
      );
      await refreshSandboxInfo();
    } catch (err) {
      setSandboxNotice(err instanceof Error ? err.message : "Cleanup failed.");
    }
  };
  const [reloadNonce, setReloadNonce] = useState(0);
  const [previewMode, setPreviewMode] = useState<"web" | "ios-simulator">("web");

  const validatedUrl = useMemo(
    () => validatePreviewUrl(status.previewUrl),
    [status.previewUrl]
  );

  useEffect(() => {
    if (!validatedUrl.valid || !validatedUrl.origin || !status.previewToken) {
      return;
    }
    const expectedOrigin = validatedUrl.origin;
    const expectedToken = status.previewToken;

    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== expectedOrigin) return;
      if (onVisualMessage) {
        const visualMsg = validatePreviewVisualMessage(
          event.origin,
          expectedOrigin,
          expectedToken,
          event.data
        );
        if (visualMsg) {
          onVisualMessage(visualMsg);
          return;
        }
      }

      const data = event.data as Record<string, unknown> | null;
      if (
        !data ||
        typeof data !== "object" ||
        data.type !== "nova:preview-diagnostic" ||
        data.token !== expectedToken
      ) {
        return;
      }

      onBrowserDiagnostic({
        severity:
          data.severity === "warning" || data.severity === "info"
            ? data.severity
            : "error",
        category:
          typeof data.category === "string"
            ? (data.category as RuntimeDiagnostic["category"])
            : "runtime",
        message:
          typeof data.message === "string"
            ? data.message
            : "Uncaught browser runtime error.",
        filePath: typeof data.filePath === "string" ? data.filePath : undefined,
        line: typeof data.line === "number" ? data.line : undefined,
        column: typeof data.column === "number" ? data.column : undefined,
        stack: typeof data.stack === "string" ? data.stack : undefined,
      });
    };

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [validatedUrl, status.previewToken, onBrowserDiagnostic, onVisualMessage]);

  const iframeSrc = useMemo(() => {
    if (!validatedUrl.valid || !validatedUrl.normalizedUrl) return null;
    const u = new URL(validatedUrl.normalizedUrl);
    if (reloadNonce > 0) {
      u.searchParams.set("__nova_r", String(reloadNonce));
    }
    return u.toString();
  }, [validatedUrl, reloadNonce]);

  const isRunning = status.state === "running" || status.state === "reloading";
  const isStarting = status.state === "preparing" || status.state === "starting";

  const viewportBtnClass = (active: boolean) =>
    "inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] transition " +
    (active ? "bg-indigo-600 text-white" : "text-slate-400 hover:text-slate-200");

  const frameWidthClass =
    viewport === "mobile"
      ? "w-[390px] max-w-full"
      : viewport === "tablet"
        ? "w-[768px] max-w-full"
        : viewport === "desktop"
          ? "w-[1024px] max-w-full"
          : "w-full";

  return (
    <section
      aria-label="Live Preview"
      className="flex h-full min-h-0 flex-1 flex-col bg-slate-950"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/70 px-3 py-2">
        {previewMode === "web" && (
        <div
          data-testid="sandbox-runtime-bar"
          className="flex w-full flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-1.5 text-[11px]"
        >
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-slate-300">
              <span className="text-slate-400">Runtime:</span>
              <select
                aria-label="Sandbox runtime backend"
                value={selectedBackend}
                onChange={(e) => setSelectedBackend(e.target.value as SandboxBackendKind)}
                className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 text-[11px] text-slate-100"
              >
                <option value="local-process">Local Process (Host)</option>
                <option
                  value="docker-oci"
                  disabled={Boolean(sandboxCaps && !sandboxCaps.daemonReachable)}
                >
                  Docker / OCI Container {sandboxCaps?.daemonReachable ? "(Available)" : "(Unavailable)"}
                </option>
              </select>
            </label>
            <span
              className={
                "rounded px-1.5 py-0.5 text-[10px] font-medium " +
                (sandboxStatus?.backend === "docker-oci"
                  ? "bg-emerald-950 text-emerald-300"
                  : "bg-amber-950/70 text-amber-200")
              }
              title={sandboxCaps?.reason ?? "Local child-process runtime without container isolation."}
            >
              {sandboxStatus?.backend === "docker-oci"
                ? "Container-Isolated (OCI)"
                : "Local Process (Not Container-Isolated)"}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            {sandboxNotice && (
              <span className="text-[10px] text-slate-400" role="status" aria-live="polite">
                {sandboxNotice}
              </span>
            )}
            {sandboxCaps?.daemonReachable && (
              <button
                type="button"
                onClick={() => void handleCleanupStaleSandboxes()}
                className="rounded border border-slate-700 px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-slate-800"
              >
                Cleanup Stale
              </button>
            )}
          </div>
        </div>
        )}
        {previewMode === "web" && (compatibility.hasBackend || status.backend || status.database) && (
          <div className="flex w-full flex-wrap items-center justify-between gap-1.5 border-b border-slate-800/80 pb-1.5 text-[11px]">
            <div className="flex flex-wrap items-center gap-1.5">
              {compatibility.hasFrontend && (
                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">
                  FE: <strong>{status.frontend?.state ?? status.state}</strong>
                </span>
              )}
              {compatibility.hasBackend && (
                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">
                  BE: <strong>{status.backend?.state ?? (status.state === "running" ? "running" : "idle")}</strong>
                  {status.backend?.port ? ` :${status.backend.port}` : ""}
                </span>
              )}
              {status.apiBasePath && (
                <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-emerald-300">
                  proxy {status.apiBasePath}
                </span>
              )}
              {status.database && (
                <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 text-indigo-300">
                  SQLite: {status.database.tableCount}t
                </span>
              )}
            </div>
            <div className="flex items-center gap-1">
              {!isRunning && !isStarting && compatibility.hasBackend && compatibility.hasFrontend && (
                <button
                  type="button"
                  disabled={!gatewayReachable || isBusy}
                  onClick={() => onStart("fullstack")}
                  className="rounded bg-indigo-600/90 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                >
                  Run Full Stack
                </button>
              )}
              {!isRunning && !isStarting && compatibility.hasBackend && (
                <button
                  type="button"
                  disabled={!gatewayReachable || isBusy}
                  onClick={() => onStart("backend")}
                  className="rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[10px] text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                >
                  Run Backend
                </button>
              )}
              {isRunning && status.backend && onRestartService && (
                <button
                  type="button"
                  disabled={!gatewayReachable || isBusy}
                  onClick={() => onRestartService("backend")}
                  className="rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[10px] text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                >
                  Restart BE
                </button>
              )}
              {isRunning && status.frontend && onRestartService && (
                <button
                  type="button"
                  disabled={!gatewayReachable || isBusy}
                  onClick={() => onRestartService("frontend")}
                  className="rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[10px] text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                >
                  Restart FE
                </button>
              )}
            </div>
          </div>
        )}
        <div className="flex items-center gap-1.5">
          {!isRunning && !isStarting ? (
            <button
              type="button"
              onClick={() => onStart()}
              disabled={isBusy || !gatewayReachable || !compatibility.supported}
              className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Play className="h-3 w-3" />
              Run
            </button>
          ) : (
            <button
              type="button"
              onClick={onStop}
              disabled={isBusy}
              className="inline-flex items-center gap-1.5 rounded-md bg-rose-600 px-2.5 py-1 text-xs font-medium text-white transition hover:bg-rose-500 disabled:opacity-50"
            >
              <Square className="h-3 w-3" />
              Stop
            </button>
          )}

          <button
            type="button"
            onClick={onRestart}
            disabled={isBusy || !gatewayReachable || !compatibility.supported}
            title="Restart runtime"
            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-200 transition hover:bg-slate-700 disabled:opacity-50"
          >
            <RotateCw className="h-3 w-3" />
            Restart
          </button>

          {isRunning && iframeSrc && previewMode === "web" && (
            <button
              type="button"
              onClick={() => setReloadNonce((n) => n + 1)}
              title="Reload preview iframe"
              aria-label="Reload preview"
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-200 transition hover:bg-slate-700"
            >
              <RefreshCw className="h-3 w-3" />
              Reload
            </button>
          )}
        </div>

        <div
          role="group"
          aria-label="Preview mode"
          className="flex items-center rounded-md border border-slate-800 bg-slate-950 p-0.5"
        >
          <button
            type="button"
            aria-pressed={previewMode === "web"}
            onClick={() => setPreviewMode("web")}
            title="Standard Web Preview"
            className={viewportBtnClass(previewMode === "web")}
          >
            <Monitor className="h-3 w-3" />
            Web
          </button>
          <button
            type="button"
            aria-pressed={previewMode === "ios-simulator"}
            onClick={() => setPreviewMode("ios-simulator")}
            title="Device Preview (iOS Simulator via OmniEmu)"
            className={viewportBtnClass(previewMode === "ios-simulator")}
          >
            <Smartphone className="h-3 w-3" />
            Device Preview (iOS Simulator)
          </button>
        </div>

        {previewMode === "web" && (
        <div
          role="group"
          aria-label="Preview viewport size"
          className="flex items-center rounded-md border border-slate-800 bg-slate-950 p-0.5"
        >
          <button
            type="button"
            aria-pressed={viewport === "desktop"}
            onClick={() => onViewportChange("desktop")}
            title="Desktop viewport"
            className={viewportBtnClass(viewport === "desktop")}
          >
            <Monitor className="h-3 w-3" />
            Desktop
          </button>
          <button
            type="button"
            aria-pressed={viewport === "tablet"}
            onClick={() => onViewportChange("tablet")}
            title="Tablet viewport (768px)"
            className={viewportBtnClass(viewport === "tablet")}
          >
            <Tablet className="h-3 w-3" />
            Tablet
          </button>
          <button
            type="button"
            aria-pressed={viewport === "mobile"}
            onClick={() => onViewportChange("mobile")}
            title="Mobile viewport (390px)"
            className={viewportBtnClass(viewport === "mobile")}
          >
            <Smartphone className="h-3 w-3" />
            Mobile
          </button>
          <button
            type="button"
            aria-pressed={viewport === "full"}
            onClick={() => onViewportChange("full")}
            title="Full width"
            className={viewportBtnClass(viewport === "full")}
          >
            <Maximize2 className="h-3 w-3" />
            Full
          </button>
        </div>
        )}

        {onOpenVisualEditor && (
          <button
            type="button"
            onClick={onOpenVisualEditor}
            title="Open Visual Editor"
            className="inline-flex items-center gap-1 rounded-md border border-indigo-500/40 bg-indigo-500/15 px-2 py-1 text-xs font-medium text-indigo-200 transition hover:bg-indigo-500/25"
          >
            <MousePointerClick className="h-3 w-3" />
            Visual Edit
          </button>
        )}

        {isRunning && validatedUrl.valid && validatedUrl.normalizedUrl && (
          <a
            href={validatedUrl.normalizedUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-300 transition hover:bg-slate-700 hover:text-white"
          >
            <ExternalLink className="h-3 w-3" />
            Open
          </a>
        )}
      </div>

      {previewMode === "web" && (
      <div className="flex items-center justify-between border-b border-slate-800/80 bg-slate-900/40 px-3 py-1.5 text-[11px] text-slate-400">
        <span className="truncate font-mono">
          {isRunning && validatedUrl.valid
            ? validatedUrl.normalizedUrl
            : compatibility.supported
              ? compatibility.framework + " (" + (compatibility.entryPoint ?? "index.html") + ")"
              : "Preview unavailable"}
        </span>
        <span className="shrink-0 capitalize text-slate-300">
          {status.state === "reloading" ? "Reloading..." : status.state}
        </span>
      </div>
      )}

      {previewMode === "ios-simulator" ? (
        <IosSimulatorPreview
          previewUrl={validatedUrl.valid ? validatedUrl.normalizedUrl : status.previewUrl}
          runtimeRunning={isRunning}
          gatewayReachable={gatewayReachable}
          onStartRuntime={() => onStart()}
        />
      ) : (
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-slate-950 p-3">
        {!gatewayReachable ? (
          <div className="max-w-md rounded-xl border border-amber-500/30 bg-amber-500/5 p-5 text-center">
            <ServerOff className="mx-auto mb-2.5 h-7 w-7 text-amber-400" />
            <h3 className="text-sm font-semibold text-amber-200">
              Local Runtime Gateway Offline
            </h3>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-300">
              Start NOVA BUILDER with the local Node gateway to run projects in an
              isolated local preview process:
            </p>
            <code className="mt-3 block rounded-md border border-slate-800 bg-slate-900 px-3 py-2 font-mono text-xs text-indigo-300">
              npm run dev:all
            </code>
          </div>
        ) : !compatibility.supported ? (
          <div className="max-w-md rounded-xl border border-slate-800 bg-slate-900/70 p-5 text-center">
            <AlertTriangle className="mx-auto mb-2.5 h-7 w-7 text-amber-400" />
            <h3 className="text-sm font-semibold text-slate-100">
              Project Not Supported by Web Runtime
            </h3>
            <ul className="mt-2 space-y-1 text-left text-xs text-slate-400">
              {compatibility.issues.map((issue, idx) => (
                <li key={idx}>• {issue}</li>
              ))}
            </ul>
          </div>
        ) : status.state === "failed" ? (
          <div className="max-w-md rounded-xl border border-rose-500/30 bg-rose-500/5 p-5 text-center">
            <AlertTriangle className="mx-auto mb-2.5 h-7 w-7 text-rose-400" />
            <h3 className="text-sm font-semibold text-rose-200">
              Runtime Failed to Start
            </h3>
            <p className="mt-1.5 text-xs text-rose-300/90">
              {status.error?.message ?? "An unexpected runtime failure occurred."}
            </p>
            <div className="mt-4 flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => onStart()}
                className="inline-flex items-center gap-1.5 rounded-md bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-100 hover:bg-slate-700"
              >
                <RotateCw className="h-3.5 w-3.5" />
                Retry
              </button>
              {onFixWithAI && errorDiagnostics.length > 0 && (
                <button
                  type="button"
                  onClick={() => onFixWithAI(errorDiagnostics)}
                  className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  Fix with AI
                </button>
              )}
            </div>
          </div>
        ) : isStarting ? (
          <div className="flex flex-col items-center gap-2 text-slate-300">
            <Loader2 className="h-6 w-6 animate-spin text-indigo-400" />
            <p className="text-xs font-medium">
              {status.state === "preparing"
                ? "Preparing isolated project workspace..."
                : "Starting local preview server..."}
            </p>
          </div>
        ) : isRunning && iframeSrc ? (
          <div
            data-testid="preview-viewport-frame"
            data-viewport={viewport}
            className={"flex h-full flex-col overflow-hidden rounded-lg border border-slate-800 bg-white shadow-xl transition-all " + frameWidthClass}
          >
            <iframe
              ref={iframeRef}
              key={iframeSrc}
              title="NOVA Live Application Preview"
              src={iframeSrc}
              sandbox="allow-scripts allow-forms allow-modals allow-popups allow-same-origin"
              className="h-full w-full border-0 bg-white"
            />
          </div>
        ) : (
          <div className="max-w-sm rounded-xl border border-slate-800 bg-slate-900/60 p-6 text-center">
            <Play className="mx-auto mb-2.5 h-7 w-7 text-emerald-400" />
            <h3 className="text-sm font-semibold text-slate-100">
              {status.state === "stopped"
                ? "Runtime Stopped"
                : "Ready to Run Locally"}
            </h3>
            <p className="mt-1.5 text-xs text-slate-400">
              Launch this project in an isolated local child process on{" "}
              <code className="text-slate-300">127.0.0.1</code> with live reload
              and runtime error capture.
            </p>
            {compatibility.warnings.length > 0 && (
              <div className="mt-3 rounded-md border border-amber-500/30 bg-amber-500/10 p-2 text-left text-[11px] text-amber-200">
                {compatibility.warnings.map((w, i) => (
                  <p key={i}>• {w}</p>
                ))}
              </div>
            )}
            <button
              type="button"
              onClick={() => onStart()}
              disabled={isBusy}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-medium text-white transition hover:bg-emerald-500 disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" />
              Start Live Preview
            </button>
          </div>
        )}
      </div>
      )}
    </section>
  );
}
