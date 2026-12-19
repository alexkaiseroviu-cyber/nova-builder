import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  FileText,
  GitCompare,
  Save,
  Sparkles,
} from "lucide-react";
import { FormatError, formatFileContent } from "../../core/filesystem/formatter";
import type { FileChangeAction } from "../../core/generation/models";
import type { ProjectFile } from "../../core/projects/models";
import {
  CodeMirrorSurface,
  type CursorPosition,
  type JumpToLineTarget,
} from "./CodeMirrorSurface";

interface CodeEditorProps {
  file: ProjectFile | null;
  draftContent: string;
  isDirty: boolean;
  isSaving: boolean;
  fontSize: number;
  jumpToLine?: JumpToLineTarget | null;
  pendingAction?: FileChangeAction;
  onInspectPendingDiff?: () => void;
  onChange: (nextContent: string) => void;
  onSave: () => Promise<void>;
}

function formatByteSize(text: string): string {
  const bytes = new TextEncoder().encode(text).length;
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export function CodeEditor({
  file,
  draftContent,
  isDirty,
  isSaving,
  fontSize,
  jumpToLine,
  pendingAction,
  onInspectPendingDiff,
  onChange,
  onSave,
}: CodeEditorProps) {
  const [cursor, setCursor] = useState<CursorPosition>({ line: 1, column: 1 });
  const [formatNotice, setFormatNotice] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);

  useEffect(() => {
    setFormatNotice(null);
    setCursor({ line: 1, column: 1 });
  }, [file?.path]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        if (!file || !isDirty) return;
        event.preventDefault();
        void onSave();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [file, isDirty, onSave]);

  const handleFormat = useCallback(() => {
    if (!file) return;
    try {
      const result = formatFileContent(draftContent, file.language);
      if (result.changed) {
        onChange(result.formatted);
        setFormatNotice({ kind: "ok", text: "Formatted" });
      } else {
        setFormatNotice({ kind: "ok", text: "Already formatted" });
      }
    } catch (err) {
      setFormatNotice({
        kind: "error",
        text:
          err instanceof FormatError
            ? err.message
            : "Could not format file.",
      });
    }
  }, [draftContent, file, onChange]);

  const fileSizeLabel = useMemo(
    () => formatByteSize(draftContent),
    [draftContent]
  );

  if (!file) {
    return (
      <section className="flex flex-1 flex-col items-center justify-center bg-slate-950 p-8 text-center text-slate-400">
        <FileText className="h-8 w-8 text-slate-600" />
        <h2 className="mt-3 text-sm font-semibold text-slate-200">
          No file selected
        </h2>
        <p className="mt-1 text-xs text-slate-500">
          Select a file from the left tree, press Ctrl/⌘+P to Quick Open, or create a new file.
        </p>
      </section>
    );
  }

  return (
    <section
      aria-label="Code editor"
      className="flex min-h-[380px] flex-1 flex-col overflow-hidden bg-slate-950"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/50 px-4 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-xs font-medium text-slate-200">
            {file.path}
          </span>
          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-400 uppercase">
            {file.language}
          </span>
          {isDirty ? (
            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
              Unsaved
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-[11px] text-emerald-400">
              <CheckCircle2 className="h-3 w-3" />
              Saved
            </span>
          )}
          {formatNotice && (
            <span
              role={formatNotice.kind === "error" ? "alert" : "status"}
              className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                formatNotice.kind === "error"
                  ? "bg-rose-500/15 text-rose-300"
                  : "bg-indigo-500/15 text-indigo-300"
              }`}
            >
              {formatNotice.text}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {pendingAction && onInspectPendingDiff && (
            <button
              type="button"
              onClick={onInspectPendingDiff}
              className="inline-flex items-center gap-1 rounded-md border border-indigo-500/40 bg-indigo-500/15 px-2.5 py-1 text-xs font-medium text-indigo-200 transition hover:bg-indigo-500/25"
            >
              <GitCompare className="h-3.5 w-3.5" />
              View Pending Diff
            </button>
          )}
          <button
            type="button"
            onClick={handleFormat}
            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:bg-slate-800"
          >
            <Sparkles className="h-3.5 w-3.5 text-indigo-400" />
            Format
          </button>
          <button
            type="button"
            disabled={!isDirty || isSaving}
            onClick={() => void onSave()}
            className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3 py-1 text-xs font-medium text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500"
          >
            <Save className="h-3.5 w-3.5" />
            {isSaving ? "Saving..." : "Save (Ctrl/⌘+S)"}
          </button>
        </div>
      </div>

      <CodeMirrorSurface
        filePath={file.path}
        language={file.language}
        value={draftContent}
        fontSize={fontSize}
        jumpToLine={jumpToLine}
        onChange={onChange}
        onSave={() => {
          if (isDirty && !isSaving) {
            void onSave();
          }
        }}
        onCursorChange={setCursor}
      />

      <footer
        aria-label="Editor status bar"
        className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 bg-slate-900/70 px-4 py-1 text-[11px] text-slate-400"
      >
        <div className="flex items-center gap-3">
          <span className="font-mono text-slate-300">{file.path}</span>
          <span className="uppercase text-slate-500">{file.language}</span>
        </div>
        <div className="flex items-center gap-3 font-mono">
          <span>
            Ln {cursor.line}, Col {cursor.column}
          </span>
          <span>{fileSizeLabel}</span>
          <span className={isDirty ? "text-amber-300" : "text-emerald-400"}>
            {isDirty ? "Modified" : "Saved"}
          </span>
        </div>
      </footer>
    </section>
  );
}
