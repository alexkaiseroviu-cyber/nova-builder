import { useState, type FormEvent } from "react";
import {
  FileCode2,
  FilePlus2,
  Pencil,
  Trash2,
  Check,
  X,
} from "lucide-react";
import type { ProjectFile } from "../../core/projects/models";

interface FileTreeProps {
  files: ProjectFile[];
  activePath: string | null;
  dirtyPaths: ReadonlySet<string>;
  onSelectFile: (path: string) => void;
  onCreateFile: (path: string) => Promise<void>;
  onRenameFile: (oldPath: string, newPath: string) => Promise<void>;
  onRequestDeleteFile: (path: string) => void;
}

export function FileTree({
  files,
  activePath,
  dirtyPaths,
  onSelectFile,
  onCreateFile,
  onRenameFile,
  onRequestDeleteFile,
}: FileTreeProps) {
  const [creating, setCreating] = useState(false);
  const [newPath, setNewPath] = useState("");
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [treeError, setTreeError] = useState<string | null>(null);

  const handleCreateSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setTreeError(null);
    try {
      await onCreateFile(newPath);
      setNewPath("");
      setCreating(false);
    } catch (err) {
      setTreeError(err instanceof Error ? err.message : "Failed to create file.");
    }
  };

  const handleRenameSubmit = async (event: FormEvent, oldPath: string) => {
    event.preventDefault();
    setTreeError(null);
    try {
      await onRenameFile(oldPath, renameDraft);
      setRenamingPath(null);
      setRenameDraft("");
    } catch (err) {
      setTreeError(err instanceof Error ? err.message : "Failed to rename file.");
    }
  };

  return (
    <aside
      aria-label="Project files"
      className="flex h-full flex-col border-b border-slate-800 bg-slate-900/60 lg:w-64 lg:shrink-0 lg:border-r lg:border-b-0"
    >
      <div className="flex items-center justify-between border-b border-slate-800 px-3.5 py-2.5">
        <span className="text-xs font-semibold tracking-wider text-slate-400 uppercase">
          Files ({files.length})
        </span>
        <button
          type="button"
          onClick={() => {
            setCreating((prev) => !prev);
            setTreeError(null);
          }}
          aria-label="New file"
          title="New file"
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-indigo-300 transition hover:bg-indigo-500/15"
        >
          <FilePlus2 className="h-3.5 w-3.5" />
          New
        </button>
      </div>

      {treeError && (
        <div
          role="alert"
          className="mx-2.5 mt-2 rounded-md border border-rose-500/40 bg-rose-950/60 px-2.5 py-1.5 text-xs text-rose-200"
        >
          {treeError}
        </div>
      )}

      {creating && (
        <form
          onSubmit={handleCreateSubmit}
          className="border-b border-slate-800 p-2.5"
        >
          <label htmlFor="new-file-path-input" className="sr-only">
            New file path
          </label>
          <input
            id="new-file-path-input"
            type="text"
            value={newPath}
            onChange={(e) => setNewPath(e.target.value)}
            placeholder="e.g. src/utils.ts"
            autoFocus
            className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
          />
          <div className="mt-2 flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => {
                setCreating(false);
                setNewPath("");
                setTreeError(null);
              }}
              className="rounded px-2 py-1 text-xs text-slate-400 hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded bg-indigo-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-indigo-500"
            >
              Add
            </button>
          </div>
        </form>
      )}

      <ul className="flex-1 space-y-0.5 overflow-y-auto p-2">
        {files.length === 0 ? (
          <li className="px-2 py-4 text-center text-xs text-slate-500">
            No files in this project.
          </li>
        ) : (
          files.map((file) => {
            const isActive = file.path === activePath;
            const isDirty = dirtyPaths.has(file.path);
            const isRenaming = renamingPath === file.path;

            if (isRenaming) {
              return (
                <li key={file.path} className="p-1">
                  <form
                    onSubmit={(e) => void handleRenameSubmit(e, file.path)}
                    className="flex items-center gap-1"
                  >
                    <input
                      type="text"
                      aria-label={`Rename ${file.path}`}
                      value={renameDraft}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      autoFocus
                      className="min-w-0 flex-1 rounded border border-indigo-500 bg-slate-950 px-2 py-1 text-xs text-white focus:outline-none"
                    />
                    <button
                      type="submit"
                      aria-label="Confirm file rename"
                      className="rounded p-1 text-emerald-400 hover:bg-slate-800"
                    >
                      <Check className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label="Cancel file rename"
                      onClick={() => setRenamingPath(null)}
                      className="rounded p-1 text-slate-400 hover:bg-slate-800"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </form>
                </li>
              );
            }

            return (
              <li
                key={file.path}
                className={`group flex items-center justify-between gap-1 rounded-md px-2 py-1.5 text-xs transition ${
                  isActive
                    ? "bg-indigo-500/15 text-indigo-200"
                    : "text-slate-300 hover:bg-slate-800/70"
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectFile(file.path)}
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                >
                  <FileCode2
                    className={`h-3.5 w-3.5 shrink-0 ${
                      isActive ? "text-indigo-400" : "text-slate-500"
                    }`}
                  />
                  <span className="truncate font-mono">{file.path}</span>
                  {isDirty && (
                    <span
                      title="Unsaved changes"
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400"
                    />
                  )}
                </button>

                <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition group-hover:opacity-100 focus-within:opacity-100">
                  <button
                    type="button"
                    onClick={() => {
                      setRenamingPath(file.path);
                      setRenameDraft(file.path);
                      setTreeError(null);
                    }}
                    aria-label={`Rename file ${file.path}`}
                    className="rounded p-1 text-slate-400 hover:bg-slate-700 hover:text-white"
                  >
                    <Pencil className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onRequestDeleteFile(file.path)}
                    aria-label={`Delete file ${file.path}`}
                    className="rounded p-1 text-slate-400 hover:bg-rose-500/20 hover:text-rose-300"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              </li>
            );
          })
        )}
      </ul>
    </aside>
  );
}
