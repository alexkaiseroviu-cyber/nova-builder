import { useEffect, useMemo } from "react";
import { CheckCircle2, FileText, Save } from "lucide-react";
import type { ProjectFile } from "../../core/projects/models";

interface CodeEditorProps {
  file: ProjectFile | null;
  draftContent: string;
  isDirty: boolean;
  isSaving: boolean;
  fontSize: number;
  onChange: (nextContent: string) => void;
  onSave: () => Promise<void>;
}

export function CodeEditor({
  file,
  draftContent,
  isDirty,
  isSaving,
  fontSize,
  onChange,
  onSave,
}: CodeEditorProps) {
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

  const lineCount = useMemo(
    () => Math.max(1, draftContent.split("\n").length),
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
          Select a file from the left tree or create a new file to start editing.
        </p>
      </section>
    );
  }

  return (
    <section
      aria-label="Code editor"
      className="flex min-h-[380px] flex-1 flex-col bg-slate-950"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/50 px-4 py-2">
        <div className="flex items-center gap-2.5">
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
        </div>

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

      <div className="relative flex flex-1 overflow-hidden">
        <div
          aria-hidden="true"
          style={{ fontSize: `${fontSize}px` }}
          className="hidden select-none border-r border-slate-800/80 bg-slate-950 px-3 py-4 text-right font-mono leading-6 text-slate-600 sm:block"
        >
          {Array.from({ length: lineCount }, (_, idx) => (
            <div key={idx + 1}>{idx + 1}</div>
          ))}
        </div>

        <textarea
          aria-label={`Editor for ${file.path}`}
          value={draftContent}
          onChange={(e) => onChange(e.target.value)}
          spellCheck={false}
          style={{ fontSize: `${fontSize}px` }}
          className="code-surface h-full w-full flex-1 resize-none bg-slate-950 p-4 leading-6 text-slate-100 focus:outline-none"
        />
      </div>
    </section>
  );
}
