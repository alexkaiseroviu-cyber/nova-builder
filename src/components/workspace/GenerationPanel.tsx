import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  AlertCircle,
  Check,
  Cpu,
  History,
  Loader2,
  RotateCcw,
  Server,
  Settings2,
  Sparkles,
  Square,
  Trash2,
} from "lucide-react";
import type { GenerationRecord } from "../../core/generation/models";
import { useApp } from "../../state/appServices";
import { ConfirmDialog } from "../common/ConfirmDialog";

type PanelTab = "generate" | "history" | "providers";

interface GenerationPanelProps {
  projectId: string;
  activeFilePath: string | null;
  onSelectFile?: (path: string) => void;
}

function statusBadgeClass(status: GenerationRecord["status"]): string {
  switch (status) {
    case "applied":
      return "bg-emerald-500/15 text-emerald-300";
    case "planned":
      return "bg-indigo-500/15 text-indigo-300";
    case "rolled_back":
      return "bg-amber-500/15 text-amber-300";
    case "failed":
      return "bg-rose-500/15 text-rose-300";
    case "cancelled":
      return "bg-slate-700 text-slate-300";
    default:
      return "bg-slate-800 text-slate-400";
  }
}

export function GenerationPanel({
  projectId,
  activeFilePath,
  onSelectFile,
}: GenerationPanelProps) {
  const {
    settings,
    gatewayHealth,
    providerReports,
    deploymentRegistry,
    setView,
    listGenerationHistory,
    generatePlan,
    applyGeneration,
    rollbackGeneration,
  } = useApp();

  const [tab, setTab] = useState<PanelTab>("generate");
  const [prompt, setPrompt] = useState("");
  const [isGenerating, setIsGenerating] = useState(false);
  const [streamPreview, setStreamPreview] = useState("");
  const [pendingRecord, setPendingRecord] = useState<GenerationRecord | null>(
    null
  );
  const [panelError, setPanelError] = useState<string | null>(null);
  const [isApplying, setIsApplying] = useState(false);
  const [history, setHistory] = useState<GenerationRecord[]>([]);
  const [rollbackTarget, setRollbackTarget] =
    useState<GenerationRecord | null>(null);
  const [isRollingBack, setIsRollingBack] = useState(false);

  const abortRef = useRef<AbortController | null>(null);

  const loadHistory = useCallback(async () => {
    const records = await listGenerationHistory(projectId);
    setHistory(records);
  }, [listGenerationHistory, projectId]);

  useEffect(() => {
    setPendingRecord(null);
    setPanelError(null);
    setStreamPreview("");
    void loadHistory();
  }, [projectId, loadHistory]);

  const activeProvider = providerReports.find(
    (p) => p.id === settings.defaultAIProviderId
  );
  const providerReady =
    gatewayHealth.online && activeProvider?.status.availability === "ready";
  const deployReports = deploymentRegistry.discoverCapabilities();

  const handleCancel = () => {
    abortRef.current?.abort();
    abortRef.current = null;
  };

  const handleGenerate = async (event: FormEvent) => {
    event.preventDefault();
    if (!prompt.trim() || isGenerating) return;

    const controller = new AbortController();
    abortRef.current = controller;
    setIsGenerating(true);
    setPanelError(null);
    setPendingRecord(null);
    setStreamPreview("");

    try {
      const endpoint =
        settings.defaultAIProviderId === "generic-http"
          ? settings.genericHttpConfig.baseUrl
          : settings.providerEndpoints[settings.defaultAIProviderId];

      const record = await generatePlan(
        {
          projectId,
          prompt: prompt.trim(),
          activeFilePath,
          providerId: settings.defaultAIProviderId,
          model: settings.defaultAIModel,
          baseUrl: endpoint?.trim() || undefined,
          timeoutMs: settings.requestTimeoutMs,
          genericHttp:
            settings.defaultAIProviderId === "generic-http"
              ? settings.genericHttpConfig
              : undefined,
        },
        {
          onDelta: (_chunk, accumulated) => {
            setStreamPreview(accumulated);
          },
        },
        controller.signal
      );

      await loadHistory();

      if (record.status === "planned") {
        setPendingRecord(record);
      } else if (record.error) {
        setPanelError(record.error);
      }
    } catch (err) {
      setPanelError(
        err instanceof Error ? err.message : "Failed to generate plan."
      );
    } finally {
      abortRef.current = null;
      setIsGenerating(false);
    }
  };

  const handleApply = async () => {
    if (!pendingRecord || isApplying) return;
    setIsApplying(true);
    setPanelError(null);
    try {
      const { record } = await applyGeneration(pendingRecord.id);
      setPendingRecord(null);
      setPrompt("");
      setStreamPreview("");
      await loadHistory();
      const firstChanged = record.operations.find((op) => op.action !== "delete");
      if (firstChanged && onSelectFile) {
        onSelectFile(firstChanged.path);
      }
    } catch (err) {
      setPanelError(
        err instanceof Error ? err.message : "Failed to apply changes."
      );
    } finally {
      setIsApplying(false);
    }
  };

  const handleConfirmRollback = async () => {
    if (!rollbackTarget) return;
    setIsRollingBack(true);
    setPanelError(null);
    try {
      await rollbackGeneration(rollbackTarget.id);
      setRollbackTarget(null);
      await loadHistory();
    } catch (err) {
      setPanelError(
        err instanceof Error ? err.message : "Failed to roll back generation."
      );
    } finally {
      setIsRollingBack(false);
    }
  };

  return (
    <aside
      aria-label="AI Builder and Generation Panel"
      className="flex flex-col border-t border-slate-800 bg-slate-900/60 xl:w-96 xl:shrink-0 xl:border-t-0 xl:border-l"
    >
      {/* Tab bar */}
      <div
        role="tablist"
        aria-label="Workspace AI panel tabs"
        className="flex items-center border-b border-slate-800 px-2 pt-2"
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === "generate"}
          onClick={() => setTab("generate")}
          className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition ${
            tab === "generate"
              ? "border-indigo-400 text-white"
              : "border-transparent text-slate-400 hover:text-slate-200"
          }`}
        >
          <Sparkles className="h-3.5 w-3.5 text-indigo-400" />
          Generate
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={tab === "history"}
          onClick={() => setTab("history")}
          className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition ${
            tab === "history"
              ? "border-indigo-400 text-white"
              : "border-transparent text-slate-400 hover:text-slate-200"
          }`}
        >
          <History className="h-3.5 w-3.5 text-cyan-400" />
          History ({history.length})
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={tab === "providers"}
          onClick={() => setTab("providers")}
          className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition ${
            tab === "providers"
              ? "border-indigo-400 text-white"
              : "border-transparent text-slate-400 hover:text-slate-200"
          }`}
        >
          <Cpu className="h-3.5 w-3.5 text-slate-400" />
          Providers
        </button>
      </div>

      {/* GENERATE TAB */}
      {tab === "generate" && (
        <div className="flex flex-1 flex-col space-y-4 overflow-y-auto p-4">
          {/* Active provider & gateway status */}
          <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs">
            <div className="min-w-0">
              <div className="truncate font-medium text-slate-200">
                {activeProvider?.name ?? settings.defaultAIProviderId}
              </div>
              <div className="truncate font-mono text-[11px] text-cyan-300">
                {settings.defaultAIModel}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setView("settings")}
              className="inline-flex shrink-0 items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
            >
              <Settings2 className="h-3 w-3" />
              Configure
            </button>
          </div>

          {!gatewayHealth.online && (
            <div
              role="status"
              className="rounded-lg border border-amber-500/30 bg-amber-950/25 p-3 text-xs text-amber-200"
            >
              <div className="flex items-center gap-2 font-semibold">
                <Server className="h-4 w-4 shrink-0 text-amber-400" />
                Local AI Gateway Offline
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-amber-200/80">
                Start the gateway with <code>npm run dev:gateway</code> (or{" "}
                <code>npm run dev:all</code>) and configure a provider in
                Settings to generate real code changes.
              </p>
            </div>
          )}

          {gatewayHealth.online && !providerReady && (
            <div
              role="status"
              className="rounded-lg border border-amber-500/30 bg-amber-950/25 p-3 text-xs text-amber-200"
            >
              <p className="font-medium">
                {activeProvider?.name ?? settings.defaultAIProviderId} is not
                configured yet.
              </p>
              <p className="mt-1 text-[11px] text-amber-200/80">
                {activeProvider?.status.summary ??
                  "Configure server-side credentials in .env and open Settings."}
              </p>
            </div>
          )}

          <form onSubmit={handleGenerate} className="space-y-2.5">
            <label
              htmlFor="ai-generation-prompt"
              className="block text-xs font-medium tracking-wide text-slate-300 uppercase"
            >
              Describe Changes or Features
            </label>
            <textarea
              id="ai-generation-prompt"
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="e.g. Add a responsive counter component in src/Counter.tsx and wire it into src/App.tsx"
              className="w-full resize-y rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs leading-relaxed text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
            />
            <div className="flex items-center gap-2">
              <button
                type="submit"
                disabled={isGenerating || !gatewayHealth.online || !prompt.trim()}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isGenerating ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                {isGenerating ? "Generating Plan..." : "Generate Plan"}
              </button>

              {isGenerating && (
                <button
                  type="button"
                  onClick={handleCancel}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-950/60 px-3 py-2 text-xs font-medium text-rose-200 hover:bg-rose-900/60"
                >
                  <Square className="h-3 w-3" />
                  Cancel
                </button>
              )}
            </div>
          </form>

          {panelError && (
            <div
              role="alert"
              className="rounded-lg border border-rose-500/40 bg-rose-950/50 p-3 text-xs text-rose-200"
            >
              <div className="flex items-center gap-1.5 font-semibold text-rose-300">
                <AlertCircle className="h-4 w-4 shrink-0" />
                Generation Error
              </div>
              <p className="mt-1 leading-relaxed">{panelError}</p>
            </div>
          )}

          {isGenerating && streamPreview && (
            <div className="rounded-lg border border-slate-800 bg-slate-950 p-3">
              <div className="text-[10px] font-semibold tracking-wider text-indigo-300 uppercase">
                Streaming Model Output
              </div>
              <pre className="mt-1.5 max-h-40 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[11px] text-slate-300">
                {streamPreview}
              </pre>
            </div>
          )}

          {/* Reviewable Plan & Diff Preview */}
          {pendingRecord?.plan && (
            <section
              aria-label="Generation plan preview"
              className="space-y-3 rounded-xl border border-indigo-500/40 bg-slate-950/90 p-3.5"
            >
              <div>
                <div className="text-[10px] font-semibold tracking-wider text-indigo-300 uppercase">
                  Proposed Plan (Review Before Applying)
                </div>
                <p className="mt-1 text-xs font-medium text-white">
                  {pendingRecord.plan.summary}
                </p>
                {pendingRecord.plan.architectureNotes.length > 0 && (
                  <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[11px] text-slate-400">
                    {pendingRecord.plan.architectureNotes.map((note, idx) => (
                      <li key={idx}>{note}</li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="space-y-2">
                {pendingRecord.diffSummaries.map((diff) => (
                  <div
                    key={diff.path}
                    className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono text-[11px] font-medium text-slate-100">
                        {diff.action === "create"
                          ? "+ "
                          : diff.action === "delete"
                            ? "- "
                            : "~ "}
                        {diff.path}
                      </span>
                      <span className="shrink-0 font-mono text-[10px]">
                        {diff.linesAdded > 0 && (
                          <span className="text-emerald-400">
                            +{diff.linesAdded}
                          </span>
                        )}{" "}
                        {diff.linesRemoved > 0 && (
                          <span className="text-rose-400">
                            -{diff.linesRemoved}
                          </span>
                        )}
                      </span>
                    </div>
                    {diff.rationale && (
                      <p className="mt-1 text-[11px] text-slate-400">
                        {diff.rationale}
                      </p>
                    )}
                    {diff.previewLines.length > 0 && (
                      <pre className="mt-2 max-h-28 overflow-auto rounded bg-slate-950 p-2 font-mono text-[10px] leading-4">
                        {diff.previewLines.slice(0, 12).map((line, idx) => (
                          <div
                            key={idx}
                            className={
                              line.type === "added"
                                ? "text-emerald-300"
                                : line.type === "removed"
                                  ? "text-rose-300"
                                  : "text-slate-500"
                            }
                          >
                            {line.type === "added"
                              ? "+"
                              : line.type === "removed"
                                ? "-"
                                : " "}
                            {line.text}
                          </div>
                        ))}
                      </pre>
                    )}
                  </div>
                ))}
              </div>

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={isApplying}
                  onClick={() => void handleApply()}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50"
                >
                  <Check className="h-3.5 w-3.5" />
                  {isApplying ? "Applying..." : "Apply Changes"}
                </button>
                <button
                  type="button"
                  disabled={isApplying}
                  onClick={() => setPendingRecord(null)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Discard
                </button>
              </div>
            </section>
          )}
        </div>
      )}

      {/* HISTORY TAB */}
      {tab === "history" && (
        <div className="flex-1 space-y-2.5 overflow-y-auto p-4">
          {history.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-800 p-6 text-center text-xs text-slate-400">
              No generation runs recorded for this project yet.
            </div>
          ) : (
            history.map((rec) => (
              <article
                key={rec.id}
                className="rounded-lg border border-slate-800 bg-slate-950/70 p-3 text-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="line-clamp-2 font-medium text-slate-100">
                    {rec.prompt}
                  </p>
                  <span
                    className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${statusBadgeClass(
                      rec.status
                    )}`}
                  >
                    {rec.status}
                  </span>
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                  <span className="font-mono text-cyan-300">{rec.model}</span>
                  <span>·</span>
                  <span>
                    {rec.operations.length}{" "}
                    {rec.operations.length === 1 ? "file" : "files"}
                  </span>
                </div>
                {rec.plan?.summary && (
                  <p className="mt-1.5 text-[11px] text-slate-300">
                    {rec.plan.summary}
                  </p>
                )}
                {rec.error && (
                  <p className="mt-1.5 text-[11px] text-rose-300">{rec.error}</p>
                )}
                {rec.status === "applied" && (
                  <button
                    type="button"
                    onClick={() => setRollbackTarget(rec)}
                    className="mt-2.5 inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-950/40 px-2.5 py-1 text-[11px] font-medium text-amber-200 transition hover:bg-amber-900/50"
                  >
                    <RotateCcw className="h-3 w-3" />
                    Rollback Changes
                  </button>
                )}
              </article>
            ))
          )}
        </div>
      )}

      {/* PROVIDERS TAB */}
      {tab === "providers" && (
        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          <div className="space-y-2">
            <div className="text-xs font-semibold text-slate-200">
              AI Providers ({providerReports.length})
            </div>
            {providerReports.map((provider) => (
              <div
                key={provider.id}
                className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-slate-100">
                    {provider.name}
                  </span>
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                    {provider.status.availability}
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-slate-400">
                  {provider.status.summary}
                </p>
              </div>
            ))}
          </div>

          <div className="space-y-2">
            <div className="text-xs font-semibold text-slate-200">
              Deployment Connectors ({deployReports.length})
            </div>
            {deployReports.map((connector) => (
              <div
                key={connector.id}
                className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-slate-100">
                    {connector.name}
                  </span>
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                    {connector.status.availability === "ready"
                      ? "Ready"
                      : connector.status.plannedPhase}
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-slate-400">
                  {connector.status.summary}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}

      <ConfirmDialog
        open={rollbackTarget !== null}
        title="Rollback Generation"
        description={
          rollbackTarget
            ? `Restore the ${rollbackTarget.snapshots.length} file(s) modified by "${rollbackTarget.prompt}" to their exact pre-generation state?`
            : ""
        }
        confirmLabel="Confirm Rollback"
        destructive
        busy={isRollingBack}
        onConfirm={() => void handleConfirmRollback()}
        onCancel={() => setRollbackTarget(null)}
      />
    </aside>
  );
}
