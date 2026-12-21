import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Layers, RotateCcw, SlidersHorizontal } from "lucide-react";
import type {
  PreviewViewport,
  RuntimeCompatibilityReport,
  RuntimeDiagnostic,
  RuntimeStatusSnapshot,
} from "../../core/runtime/contracts";
import { validatePreviewUrl } from "../../core/runtime/previewUrl";
import type {
  PreviewToHostVisualMessage,
  ProjectFileSnapshot,
  SelectedVisualElement,
  VisualEditOperation,
  VisualEditPlan,
  VisualEditTransaction,
  VisualEditorMode,
  VisualTreeNode,
} from "../../core/visual-editor/contracts";
import {
  createInitialVisualHistoryState,
  planRevertVisualTransaction,
  planVisualRedo,
  planVisualUndo,
  recordVisualTransaction,
  type VisualHistoryState,
} from "../../core/visual-editor/historyManager";
import { postVisualCommandToPreview } from "../../core/visual-editor/previewBridge";
import { computeContentHash } from "../../core/visual-editor/sanitizers";
import { planVisualEdit } from "../../core/visual-editor/sourceEditEngine";
import { resolveSourceMapping } from "../../core/visual-editor/sourceMapper";
import {
  LivePreviewPanel,
  type BrowserDiagnosticPayload,
} from "../workspace/LivePreviewPanel";
import { VisualComponentTree } from "./VisualComponentTree";
import { VisualEditorToolbar } from "./VisualEditorToolbar";
import { VisualPropertiesInspector } from "./VisualPropertiesInspector";

type InspectorSubTab = "inspector" | "tree";

interface VisualEditorPanelProps {
  projectId: string;
  files: readonly ProjectFileSnapshot[];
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
  onApplyFileChange: (filePath: string, nextContent: string) => Promise<void>;
  onJumpToSource: (filePath: string, line: number) => void;
  onOpenDiffViewer: (plan: VisualEditPlan) => void;
}

export function VisualEditorPanel({
  projectId,
  files,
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
  onApplyFileChange,
  onJumpToSource,
  onOpenDiffViewer,
}: VisualEditorPanelProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [mode, setMode] = useState<VisualEditorMode>("edit");
  const [subTab, setSubTab] = useState<InspectorSubTab>("inspector");
  const [tree, setTree] = useState<VisualTreeNode[]>([]);
  const [selected, setSelected] = useState<SelectedVisualElement | null>(null);
  const [selectedFileHash, setSelectedFileHash] = useState<string | null>(null);
  const [pendingPlan, setPendingPlan] = useState<VisualEditPlan | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [history, setHistory] = useState<VisualHistoryState>(() =>
    createInitialVisualHistoryState()
  );
  const [historyOpen, setHistoryOpen] = useState(false);

  const validatedUrl = useMemo(
    () => validatePreviewUrl(status.previewUrl),
    [status.previewUrl]
  );

  // Reset visual state when switching projects
  useEffect(() => {
    setTree([]);
    setSelected(null);
    setSelectedFileHash(null);
    setPendingPlan(null);
    setEditError(null);
    setHistory(createInitialVisualHistoryState());
    setHistoryOpen(false);
  }, [projectId]);

  const sendCommand = useCallback(
    (
      command:
        | { type: "nova:visual-set-mode"; mode: VisualEditorMode }
        | { type: "nova:visual-select-id"; elementId: string | null }
        | { type: "nova:visual-select-locator"; locator: string | null }
        | { type: "nova:visual-hover-id"; elementId: string | null }
        | { type: "nova:visual-request-tree" }
        | { type: "nova:visual-set-viewport"; viewport: PreviewViewport }
    ) => {
      if (!validatedUrl.valid || !validatedUrl.origin || !status.previewToken) {
        return;
      }
      postVisualCommandToPreview(iframeRef.current, validatedUrl.origin, {
        ...command,
        token: status.previewToken,
      });
    },
    [validatedUrl, status.previewToken]
  );

  // Sync mode & viewport into preview iframe when changed
  useEffect(() => {
    sendCommand({ type: "nova:visual-set-mode", mode });
  }, [mode, sendCommand]);

  useEffect(() => {
    sendCommand({ type: "nova:visual-set-viewport", viewport });
  }, [viewport, sendCommand]);

  const captureFileHashForSelection = useCallback(
    (sel: SelectedVisualElement | null) => {
      if (!sel?.sourceLocator) {
        setSelectedFileHash(null);
        return;
      }
      const match = resolveSourceMapping({
        locatorRaw: sel.sourceLocator,
        expectedTagName: sel.tagName,
        files,
      });
      setSelectedFileHash(match.fileHash);
    },
    [files]
  );

  const handleVisualMessage = useCallback(
    (message: PreviewToHostVisualMessage) => {
      if (message.type === "nova:visual-ready") {
        setTree(message.tree);
        if (message.selected) {
          setSelected(message.selected);
          captureFileHashForSelection(message.selected);
        }
        sendCommand({ type: "nova:visual-set-mode", mode });
        return;
      }
      if (message.type === "nova:visual-tree") {
        setTree(message.tree);
        return;
      }
      if (message.type === "nova:visual-selection") {
        setSelected(message.selected);
        setPendingPlan(null);
        setEditError(null);
        captureFileHashForSelection(message.selected);
        return;
      }
      if (message.type === "nova:visual-escape") {
        setSelected(null);
        setSelectedFileHash(null);
        setPendingPlan(null);
        setEditError(null);
      }
    },
    [captureFileHashForSelection, mode, sendCommand]
  );

  const mapping = useMemo(() => {
    if (!selected) return null;
    return resolveSourceMapping({
      locatorRaw: selected.sourceLocator,
      expectedTagName: selected.tagName,
      files,
      expectedFileHash: selectedFileHash,
    });
  }, [selected, files, selectedFileHash]);

  const commitPlan = useCallback(
    async (plan: VisualEditPlan, groupKey?: string) => {
      setEditError(null);
      await onApplyFileChange(plan.filePath, plan.updatedContent);

      const tx: VisualEditTransaction = {
        id: `vtx-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        groupKey: groupKey ?? `${plan.filePath}:${plan.operation.kind}`,
        timestamp: new Date().toISOString(),
        summary: plan.summary,
        filePath: plan.filePath,
        beforeContent: plan.originalContent,
        afterContent: plan.updatedContent,
        beforeHash: plan.originalHash,
        afterHash: plan.updatedHash,
        operations: [plan.operation],
        viewport,
      };

      setHistory((prev) => recordVisualTransaction(prev, tx));
      setSelectedFileHash(computeContentHash(plan.updatedContent));
      setPendingPlan(null);
    },
    [onApplyFileChange, viewport]
  );

  const handlePreviewEdit = useCallback(
    (operation: VisualEditOperation) => {
      if (!selected) return;
      const result = planVisualEdit({
        locatorRaw: selected.sourceLocator,
        expectedTagName: selected.tagName,
        operation,
        files,
        expectedFileHash: selectedFileHash,
        viewport,
      });
      if (!result.ok) {
        setEditError(result.reason);
        setPendingPlan(null);
        return;
      }
      setEditError(null);
      setPendingPlan(result.plan);
    },
    [selected, files, selectedFileHash, viewport]
  );

  const handleApplyEdit = useCallback(
    async (operation: VisualEditOperation, groupKey?: string) => {
      if (!selected) return;
      const result = planVisualEdit({
        locatorRaw: selected.sourceLocator,
        expectedTagName: selected.tagName,
        operation,
        files,
        expectedFileHash: selectedFileHash,
        viewport,
      });
      if (!result.ok) {
        setEditError(result.reason);
        return;
      }
      try {
        await commitPlan(result.plan, groupKey);
      } catch (err) {
        setEditError(
          err instanceof Error ? err.message : "Failed to apply visual edit."
        );
      }
    },
    [selected, files, selectedFileHash, viewport, commitPlan]
  );

  const handleApplyPendingPlan = useCallback(async () => {
    if (!pendingPlan) return;
    try {
      await commitPlan(pendingPlan);
    } catch (err) {
      setEditError(
        err instanceof Error ? err.message : "Failed to apply pending visual edit."
      );
    }
  }, [pendingPlan, commitPlan]);

  const handleUndo = useCallback(async () => {
    const planned = planVisualUndo(history, files);
    if (!planned.ok) {
      setEditError(planned.reason);
      return;
    }
    setEditError(null);
    await onApplyFileChange(planned.filePath, planned.nextContent);
    setHistory(planned.nextState);
    if (selected?.sourceLocator?.startsWith(planned.filePath + ":")) {
      setSelectedFileHash(computeContentHash(planned.nextContent));
    }
  }, [history, files, onApplyFileChange, selected]);

  const handleRedo = useCallback(async () => {
    const planned = planVisualRedo(history, files);
    if (!planned.ok) {
      setEditError(planned.reason);
      return;
    }
    setEditError(null);
    await onApplyFileChange(planned.filePath, planned.nextContent);
    setHistory(planned.nextState);
    if (selected?.sourceLocator?.startsWith(planned.filePath + ":")) {
      setSelectedFileHash(computeContentHash(planned.nextContent));
    }
  }, [history, files, onApplyFileChange, selected]);

  const handleRevertTransaction = useCallback(
    async (txId: string) => {
      const planned = planRevertVisualTransaction(history, txId, files);
      if (!planned.ok) {
        setEditError(planned.reason);
        return;
      }
      setEditError(null);
      await onApplyFileChange(planned.filePath, planned.nextContent);
      setHistory(planned.nextState);
      if (selected?.sourceLocator?.startsWith(planned.filePath + ":")) {
        setSelectedFileHash(computeContentHash(planned.nextContent));
      }
    },
    [history, files, onApplyFileChange, selected]
  );

  // Keyboard shortcuts for Visual Editor undo/redo/escape when not typing in an input
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      const inEditable =
        tag === "input" ||
        tag === "textarea" ||
        tag === "select" ||
        Boolean(target?.isContentEditable) ||
        Boolean(target?.closest?.(".cm-editor"));

      if (event.key === "Escape" && !inEditable && selected) {
        setSelected(null);
        setSelectedFileHash(null);
        setPendingPlan(null);
        sendCommand({ type: "nova:visual-select-id", elementId: null });
        return;
      }

      if (!inEditable && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
        if (event.shiftKey) {
          if (history.redoStack.length > 0) {
            event.preventDefault();
            void handleRedo();
          }
        } else if (history.undoStack.length > 0) {
          event.preventDefault();
          void handleUndo();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selected, history, handleUndo, handleRedo, sendCommand]);

  const lastTransaction =
    history.undoStack[history.undoStack.length - 1] ?? null;

  return (
    <section
      aria-label="Visual Editor"
      className="flex h-full min-h-0 flex-1 flex-col bg-slate-950"
    >
      <VisualEditorToolbar
        mode={mode}
        viewport={viewport}
        canUndo={history.undoStack.length > 0}
        canRedo={history.redoStack.length > 0}
        undoCount={history.undoStack.length}
        redoCount={history.redoStack.length}
        isDirty={history.dirty}
        hasSelection={selected !== null}
        lastTransaction={lastTransaction}
        historyOpen={historyOpen}
        onModeChange={setMode}
        onUndo={() => void handleUndo()}
        onRedo={() => void handleRedo()}
        onClearSelection={() => {
          setSelected(null);
          setSelectedFileHash(null);
          setPendingPlan(null);
          sendCommand({ type: "nova:visual-select-id", elementId: null });
        }}
        onReviewLastDiff={
          lastTransaction
            ? () => {
                const plan = planVisualEdit({
                  locatorRaw: selected?.sourceLocator ?? `${lastTransaction.filePath}:1:1`,
                  operation: lastTransaction.operations[0] ?? { kind: "setText", text: "" },
                  files: [
                    ...files.filter((f) => f.path !== lastTransaction.filePath),
                    { path: lastTransaction.filePath, content: lastTransaction.beforeContent },
                  ],
                });
                if (plan.ok) {
                  onOpenDiffViewer(plan.plan);
                }
              }
            : undefined
        }
        onRevertLast={
          lastTransaction
            ? () => void handleRevertTransaction(lastTransaction.id)
            : undefined
        }
        onToggleHistory={() => setHistoryOpen((o) => !o)}
      />

      {historyOpen && (
        <div className="max-h-36 overflow-y-auto border-b border-slate-800 bg-slate-900/90 px-3 py-2">
          <div className="mb-1 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            <span>Visual Edit History ({history.undoStack.length})</span>
            <button
              type="button"
              onClick={() => setHistoryOpen(false)}
              className="text-slate-400 hover:text-slate-200"
            >
              Close
            </button>
          </div>
          {history.undoStack.length === 0 ? (
            <p className="text-[11px] text-slate-500">No visual edits yet.</p>
          ) : (
            <ul className="space-y-1">
              {[...history.undoStack].reverse().map((tx) => (
                <li
                  key={tx.id}
                  className="flex items-center justify-between gap-2 rounded bg-slate-950 px-2 py-1 text-[11px]"
                >
                  <span className="truncate text-slate-300">{tx.summary}</span>
                  <button
                    type="button"
                    onClick={() => void handleRevertTransaction(tx.id)}
                    className="inline-flex shrink-0 items-center gap-0.5 text-[10px] text-amber-300 hover:text-amber-200"
                  >
                    <RotateCcw className="h-2.5 w-2.5" />
                    Revert
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Split Live Preview + Tree/Inspector */}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* Live Preview Canvas */}
        <div className="flex min-h-[260px] min-w-0 flex-1 flex-col border-b border-slate-800 lg:border-b-0 lg:border-r">
          <LivePreviewPanel
            iframeRef={iframeRef}
            status={status}
            compatibility={compatibility}
            gatewayReachable={gatewayReachable}
            viewport={viewport}
            isBusy={isBusy}
            errorDiagnostics={errorDiagnostics}
            onViewportChange={onViewportChange}
            onStart={onStart}
            onStop={onStop}
            onRestart={onRestart}
            onRestartService={onRestartService}
            onBrowserDiagnostic={onBrowserDiagnostic}
            onFixWithAI={onFixWithAI}
            onVisualMessage={handleVisualMessage}
          />
        </div>

        {/* Right Side: Inspector & Component Tree */}
        <div className="flex min-h-[260px] w-full shrink-0 flex-col lg:w-[290px]">
          <div className="flex border-b border-slate-800 bg-slate-900/70">
            <button
              type="button"
              onClick={() => setSubTab("inspector")}
              aria-pressed={subTab === "inspector"}
              className={
                "flex flex-1 items-center justify-center gap-1.5 py-1.5 text-xs font-medium transition " +
                (subTab === "inspector"
                  ? "border-b-2 border-indigo-500 text-indigo-200"
                  : "text-slate-400 hover:text-slate-200")
              }
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              Inspector
            </button>
            <button
              type="button"
              onClick={() => setSubTab("tree")}
              aria-pressed={subTab === "tree"}
              className={
                "flex flex-1 items-center justify-center gap-1.5 py-1.5 text-xs font-medium transition " +
                (subTab === "tree"
                  ? "border-b-2 border-indigo-500 text-indigo-200"
                  : "text-slate-400 hover:text-slate-200")
              }
            >
              <Layers className="h-3.5 w-3.5" />
              Tree ({tree.length})
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-hidden">
            {subTab === "inspector" ? (
              <VisualPropertiesInspector
                selected={selected}
                mapping={mapping}
                viewport={viewport}
                pendingPlan={pendingPlan}
                editError={editError}
                onPreviewEdit={handlePreviewEdit}
                onApplyEdit={handleApplyEdit}
                onApplyPendingPlan={handleApplyPendingPlan}
                onDiscardPendingPlan={() => setPendingPlan(null)}
                onOpenDiffViewer={onOpenDiffViewer}
                onJumpToSource={onJumpToSource}
                onSelectElementId={(id) =>
                  sendCommand({ type: "nova:visual-select-id", elementId: id })
                }
              />
            ) : (
              <VisualComponentTree
                tree={tree}
                selectedId={selected?.id ?? null}
                onSelectElement={(id) => {
                  sendCommand({ type: "nova:visual-select-id", elementId: id });
                  setSubTab("inspector");
                }}
                onHoverElement={(id) =>
                  sendCommand({ type: "nova:visual-hover-id", elementId: id })
                }
              />
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
