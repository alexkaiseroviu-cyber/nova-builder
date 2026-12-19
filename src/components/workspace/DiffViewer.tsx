import { useMemo, useState } from "react";
import {
  ArrowLeft,
  Check,
  Columns2,
  GitCompare,
  Rows3,
  Trash2,
} from "lucide-react";
import { computeFileDiff } from "../../core/filesystem/diff";
import type { FileChangeAction } from "../../core/generation/models";

export interface DiffInspectionTarget {
  path: string;
  action: FileChangeAction;
  oldContent: string | null;
  newContent: string | null;
  rationale?: string;
  source: "pending" | "history";
  sourceLabel: string;
  recordId: string;
}

interface DiffViewerProps {
  target: DiffInspectionTarget;
  isApplying?: boolean;
  onBackToEditor: () => void;
  onApplyPending?: () => Promise<void>;
  onDiscardPending?: () => void;
}

function actionBadgeClass(action: FileChangeAction): string {
  if (action === "create") {
    return "bg-emerald-500/15 text-emerald-300 border-emerald-500/30";
  }
  if (action === "delete") {
    return "bg-rose-500/15 text-rose-300 border-rose-500/30";
  }
  return "bg-amber-500/15 text-amber-300 border-amber-500/30";
}

export function DiffViewer({
  target,
  isApplying = false,
  onBackToEditor,
  onApplyPending,
  onDiscardPending,
}: DiffViewerProps) {
  const [mode, setMode] = useState<"side-by-side" | "unified">("side-by-side");

  const diff = useMemo(
    () => computeFileDiff(target.oldContent, target.newContent),
    [target.oldContent, target.newContent]
  );

  return (
    <section
      aria-label={`Diff viewer for ${target.path}`}
      className="flex min-h-[380px] flex-1 flex-col overflow-hidden bg-slate-950"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/70 px-4 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <GitCompare className="h-4 w-4 text-indigo-400" />
          <span className="font-mono text-xs font-semibold text-slate-100">
            {target.path}
          </span>
          <span
            className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${actionBadgeClass(
              target.action
            )}`}
          >
            {target.action}
          </span>
          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
            {target.sourceLabel}
          </span>
          <span className="font-mono text-[11px] text-emerald-400">
            +{diff.linesAdded}
          </span>
          <span className="font-mono text-[11px] text-rose-400">
            -{diff.linesRemoved}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Diff layout mode"
            className="flex overflow-hidden rounded-md border border-slate-700 bg-slate-950 text-[11px]"
          >
            <button
              type="button"
              onClick={() => setMode("side-by-side")}
              className={`inline-flex items-center gap-1 px-2 py-1 transition ${
                mode === "side-by-side"
                  ? "bg-indigo-600/30 text-indigo-200"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Columns2 className="h-3 w-3" />
              Side-by-side
            </button>
            <button
              type="button"
              onClick={() => setMode("unified")}
              className={`inline-flex items-center gap-1 border-l border-slate-700 px-2 py-1 transition ${
                mode === "unified"
                  ? "bg-indigo-600/30 text-indigo-200"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Rows3 className="h-3 w-3" />
              Unified
            </button>
          </div>

          {target.source === "pending" && onApplyPending && (
            <button
              type="button"
              disabled={isApplying}
              onClick={() => void onApplyPending()}
              className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white transition hover:bg-emerald-500 disabled:opacity-50"
            >
              <Check className="h-3.5 w-3.5" />
              {isApplying ? "Applying..." : "Apply Plan"}
            </button>
          )}

          {target.source === "pending" && onDiscardPending && (
            <button
              type="button"
              onClick={onDiscardPending}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2.5 py-1 text-xs text-slate-300 transition hover:bg-slate-800"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Discard
            </button>
          )}

          <button
            type="button"
            onClick={onBackToEditor}
            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-slate-200 transition hover:bg-slate-800"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Editor
          </button>
        </div>
      </div>

      {target.rationale && (
        <div className="border-b border-slate-800/80 bg-slate-900/30 px-4 py-1.5 text-xs text-slate-400">
          <span className="font-medium text-slate-300">Rationale:</span>{" "}
          {target.rationale}
        </div>
      )}

      <div className="flex-1 overflow-auto font-mono text-xs leading-relaxed">
        {mode === "unified" ? (
          <table className="w-full border-collapse">
            <tbody>
              {diff.unified.map((line, idx) => (
                <tr
                  key={idx}
                  className={
                    line.type === "added"
                      ? "bg-emerald-950/45 text-emerald-200"
                      : line.type === "removed"
                        ? "bg-rose-950/45 text-rose-200"
                        : "text-slate-300"
                  }
                >
                  <td className="w-10 select-none border-r border-slate-800/70 px-2 text-right text-[11px] text-slate-600">
                    {line.oldLineNumber ?? ""}
                  </td>
                  <td className="w-10 select-none border-r border-slate-800/70 px-2 text-right text-[11px] text-slate-600">
                    {line.newLineNumber ?? ""}
                  </td>
                  <td className="w-5 select-none px-1.5 text-center font-bold">
                    {line.type === "added"
                      ? "+"
                      : line.type === "removed"
                        ? "-"
                        : " "}
                  </td>
                  <td className="whitespace-pre px-2 py-0.5">{line.text}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <table className="w-full table-fixed border-collapse">
            <thead>
              <tr className="border-b border-slate-800 bg-slate-900/50 text-[11px] text-slate-400">
                <th className="w-10 border-r border-slate-800 px-2 py-1 text-right font-normal">
                  #
                </th>
                <th className="w-1/2 border-r border-slate-800 px-3 py-1 text-left font-medium">
                  Current / Previous
                </th>
                <th className="w-10 border-r border-slate-800 px-2 py-1 text-right font-normal">
                  #
                </th>
                <th className="w-1/2 px-3 py-1 text-left font-medium">
                  Proposed / New
                </th>
              </tr>
            </thead>
            <tbody>
              {diff.sideBySide.map((row, idx) => (
                <tr key={idx} className="border-b border-slate-900/60">
                  <td className="w-10 select-none border-r border-slate-800/70 bg-slate-900/30 px-2 text-right text-[11px] text-slate-600">
                    {row.leftLineNumber ?? ""}
                  </td>
                  <td
                    className={`overflow-x-auto whitespace-pre border-r border-slate-800 px-2.5 py-0.5 ${
                      row.leftType === "removed"
                        ? "bg-rose-950/45 text-rose-200"
                        : row.leftType === "empty"
                          ? "bg-slate-950/60 text-slate-700"
                          : "text-slate-300"
                    }`}
                  >
                    {row.leftText ?? ""}
                  </td>
                  <td className="w-10 select-none border-r border-slate-800/70 bg-slate-900/30 px-2 text-right text-[11px] text-slate-600">
                    {row.rightLineNumber ?? ""}
                  </td>
                  <td
                    className={`overflow-x-auto whitespace-pre px-2.5 py-0.5 ${
                      row.rightType === "added"
                        ? "bg-emerald-950/45 text-emerald-200"
                        : row.rightType === "empty"
                          ? "bg-slate-950/60 text-slate-700"
                          : "text-slate-300"
                    }`}
                  >
                    {row.rightText ?? ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
