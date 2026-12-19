import { FileCode2, X } from "lucide-react";
import type { FileChangeAction } from "../../core/generation/models";
import { getBaseName } from "../../core/filesystem/pathValidation";

interface EditorTabsProps {
  openTabs: string[];
  activeFilePath: string | null;
  dirtyPaths: ReadonlySet<string>;
  pendingActionsByPath: ReadonlyMap<string, FileChangeAction>;
  onSelectTab: (path: string) => void;
  onCloseTab: (path: string) => void;
  onCloseOtherTabs: (keepPath: string) => void;
}

function pendingDot(action: FileChangeAction) {
  if (action === "create") {
    return (
      <span
        title="Pending AI create"
        className="rounded bg-emerald-500/20 px-1 font-mono text-[10px] font-bold text-emerald-300"
      >
        +
      </span>
    );
  }
  if (action === "delete") {
    return (
      <span
        title="Pending AI delete"
        className="rounded bg-rose-500/20 px-1 font-mono text-[10px] font-bold text-rose-300"
      >
        -
      </span>
    );
  }
  return (
    <span
      title="Pending AI update"
      className="rounded bg-amber-500/20 px-1 font-mono text-[10px] font-bold text-amber-300"
    >
      ~
    </span>
  );
}

export function EditorTabs({
  openTabs,
  activeFilePath,
  dirtyPaths,
  pendingActionsByPath,
  onSelectTab,
  onCloseTab,
  onCloseOtherTabs,
}: EditorTabsProps) {
  if (openTabs.length === 0) return null;

  return (
    <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900/70">
      <div
        role="tablist"
        aria-label="Open file tabs"
        className="flex min-w-0 flex-1 items-center overflow-x-auto"
      >
        {openTabs.map((path) => {
          const isActive = path === activeFilePath;
          const isDirty = dirtyPaths.has(path);
          const pendingAction = pendingActionsByPath.get(path);
          const label = getBaseName(path);

          return (
            <div
              key={path}
              role="tab"
              aria-selected={isActive}
              title={path}
              className={`group flex shrink-0 items-center gap-1.5 border-r border-slate-800 px-3 py-2 text-xs transition ${
                isActive
                  ? "border-t-2 border-t-indigo-500 bg-slate-950 text-slate-100"
                  : "border-t-2 border-t-transparent bg-slate-900/40 text-slate-400 hover:bg-slate-800/60 hover:text-slate-200"
              }`}
            >
              <button
                type="button"
                onClick={() => onSelectTab(path)}
                className="flex items-center gap-1.5 font-mono"
              >
                <FileCode2 className="h-3.5 w-3.5 text-slate-500" />
                <span>{label}</span>
              </button>
              {pendingAction && pendingDot(pendingAction)}
              {isDirty && (
                <span
                  aria-label={`Unsaved changes in ${path}`}
                  className="h-1.5 w-1.5 rounded-full bg-amber-400"
                />
              )}
              <button
                type="button"
                aria-label={`Close tab ${path}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseTab(path);
                }}
                className="ml-0.5 rounded p-0.5 text-slate-500 opacity-70 transition hover:bg-slate-800 hover:text-slate-200 group-hover:opacity-100"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          );
        })}
      </div>

      {openTabs.length > 1 && activeFilePath && (
        <button
          type="button"
          onClick={() => onCloseOtherTabs(activeFilePath)}
          className="shrink-0 px-2.5 py-1 text-[11px] text-slate-500 transition hover:text-slate-200"
        >
          Close others
        </button>
      )}
    </div>
  );
}
