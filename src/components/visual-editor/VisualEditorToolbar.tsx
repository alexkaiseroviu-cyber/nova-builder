import {
  Eye,
  GitCompare,
  History,
  MousePointerClick,
  Redo2,
  RotateCcw,
  Undo2,
  X,
} from "lucide-react";
import type { PreviewViewport } from "../../core/runtime/contracts";
import type {
  VisualEditTransaction,
  VisualEditorMode,
} from "../../core/visual-editor/contracts";

interface VisualEditorToolbarProps {
  mode: VisualEditorMode;
  viewport: PreviewViewport;
  canUndo: boolean;
  canRedo: boolean;
  undoCount: number;
  redoCount: number;
  isDirty: boolean;
  hasSelection: boolean;
  lastTransaction: VisualEditTransaction | null;
  historyOpen: boolean;
  onModeChange: (mode: VisualEditorMode) => void;
  onUndo: () => void;
  onRedo: () => void;
  onClearSelection: () => void;
  onReviewLastDiff?: () => void;
  onToggleHistory: () => void;
  onRevertLast?: () => void;
}

export function VisualEditorToolbar({
  mode,
  viewport,
  canUndo,
  canRedo,
  undoCount,
  redoCount,
  isDirty,
  hasSelection,
  lastTransaction,
  historyOpen,
  onModeChange,
  onUndo,
  onRedo,
  onClearSelection,
  onReviewLastDiff,
  onToggleHistory,
  onRevertLast,
}: VisualEditorToolbarProps) {
  const viewportLabel =
    viewport === "mobile"
      ? "Mobile (390px)"
      : viewport === "tablet"
        ? "Tablet (768px)"
        : viewport === "full"
          ? "Full"
          : "Desktop";

  return (
    <div
      role="toolbar"
      aria-label="Visual editor toolbar"
      className="flex flex-wrap items-center justify-between gap-1.5 border-b border-slate-800 bg-slate-900/90 px-2.5 py-1.5"
    >
      {/* Mode toggle: Preview vs Visual Edit */}
      <div className="inline-flex items-center rounded-md border border-slate-700 bg-slate-950 p-0.5">
        <button
          type="button"
          onClick={() => onModeChange("preview")}
          aria-pressed={mode === "preview"}
          className={
            "inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition " +
            (mode === "preview"
              ? "bg-slate-700 text-white"
              : "text-slate-400 hover:text-slate-200")
          }
          title="Normal interactive preview mode"
        >
          <Eye className="h-3 w-3" />
          Preview
        </button>
        <button
          type="button"
          onClick={() => onModeChange("edit")}
          aria-pressed={mode === "edit"}
          className={
            "inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition " +
            (mode === "edit"
              ? "bg-indigo-600 text-white"
              : "text-slate-400 hover:text-slate-200")
          }
          title="Click elements in preview to inspect and edit source"
        >
          <MousePointerClick className="h-3 w-3" />
          Visual Edit
        </button>
      </div>

      {/* Undo / Redo / History / Diff */}
      <div className="flex flex-wrap items-center gap-1">
        <span
          className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 text-[10px] font-medium text-slate-300"
          title="Active responsive preview viewport"
        >
          {viewportLabel}
        </span>

        {isDirty && (
          <span
            className="rounded bg-indigo-500/20 px-1.5 py-0.5 text-[10px] font-medium text-indigo-300"
            title="Visual edits applied in this session"
          >
            {undoCount} edit{undoCount === 1 ? "" : "s"}
          </span>
        )}

        <button
          type="button"
          onClick={onUndo}
          disabled={!canUndo}
          aria-label="Undo visual edit"
          title="Undo visual edit (Ctrl/Cmd+Z)"
          className="inline-flex items-center gap-0.5 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[11px] text-slate-200 transition hover:bg-slate-700 disabled:opacity-40"
        >
          <Undo2 className="h-3 w-3" />
          {undoCount > 0 && <span className="text-[10px]">{undoCount}</span>}
        </button>

        <button
          type="button"
          onClick={onRedo}
          disabled={!canRedo}
          aria-label="Redo visual edit"
          title="Redo visual edit (Ctrl/Cmd+Shift+Z)"
          className="inline-flex items-center gap-0.5 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[11px] text-slate-200 transition hover:bg-slate-700 disabled:opacity-40"
        >
          <Redo2 className="h-3 w-3" />
          {redoCount > 0 && <span className="text-[10px]">{redoCount}</span>}
        </button>

        {lastTransaction && onReviewLastDiff && (
          <button
            type="button"
            onClick={onReviewLastDiff}
            title="Review last visual edit diff"
            className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[11px] text-slate-200 transition hover:bg-slate-700"
          >
            <GitCompare className="h-3 w-3 text-indigo-400" />
            Diff
          </button>
        )}

        {lastTransaction && onRevertLast && (
          <button
            type="button"
            onClick={onRevertLast}
            title="Revert most recent visual change"
            className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[11px] text-amber-300 transition hover:bg-slate-700"
          >
            <RotateCcw className="h-3 w-3" />
            Revert
          </button>
        )}

        <button
          type="button"
          onClick={onToggleHistory}
          aria-pressed={historyOpen}
          title="Toggle visual edit history"
          className={
            "inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] transition " +
            (historyOpen
              ? "border-indigo-500/50 bg-indigo-500/20 text-indigo-200"
              : "border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700")
          }
        >
          <History className="h-3 w-3" />
        </button>

        {hasSelection && (
          <button
            type="button"
            onClick={onClearSelection}
            aria-label="Clear selection"
            title="Clear selection (Escape)"
            className="inline-flex items-center gap-0.5 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[11px] text-slate-300 transition hover:bg-slate-700"
          >
            <X className="h-3 w-3" />
            Clear
          </button>
        )}
      </div>
    </div>
  );
}
