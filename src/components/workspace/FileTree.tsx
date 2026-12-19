import { type FormEvent, useEffect, useMemo, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  FileJson,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  Pencil,
  Trash2,
  X,
} from "lucide-react";
import {
  type FileTreeNode,
  buildFileTree,
  collectAllFolderPaths,
} from "../../core/filesystem/fileTree";
import type { FileChangeAction, FileChangeOperation } from "../../core/generation/models";
import type { ProjectFile } from "../../core/projects/models";

interface FileTreeProps {
  files: ProjectFile[];
  activeFilePath: string | null;
  dirtyPaths: ReadonlySet<string>;
  pendingOperations?: readonly FileChangeOperation[];
  onSelectFile: (path: string) => void;
  onInspectPendingFile?: (path: string) => void;
  onCreateFile: (path: string) => Promise<void>;
  onRenameFile: (oldPath: string, newPath: string) => Promise<void>;
  onDuplicateFile: (sourcePath: string) => Promise<void>;
  onRequestDeleteFile: (path: string) => void;
  onRequestDeleteFolder: (folderPath: string) => void;
}

function renderFileIcon(language: string) {
  if (language === "json") {
    return <FileJson className="h-3.5 w-3.5 shrink-0 text-amber-400/80" />;
  }
  if (language === "markdown" || language === "plaintext") {
    return <FileText className="h-3.5 w-3.5 shrink-0 text-slate-400" />;
  }
  return <FileCode2 className="h-3.5 w-3.5 shrink-0 text-indigo-400/90" />;
}

function pendingBadge(action: FileChangeAction) {
  if (action === "create") {
    return {
      symbol: "+",
      title: "Pending AI create — click to inspect diff",
      className: "bg-emerald-500/20 text-emerald-300 border-emerald-500/40",
    };
  }
  if (action === "delete") {
    return {
      symbol: "-",
      title: "Pending AI delete — click to inspect diff",
      className: "bg-rose-500/20 text-rose-300 border-rose-500/40",
    };
  }
  return {
    symbol: "~",
    title: "Pending AI update — click to inspect diff",
    className: "bg-amber-500/20 text-amber-300 border-amber-500/40",
  };
}

export function FileTree({
  files,
  activeFilePath,
  dirtyPaths,
  pendingOperations = [],
  onSelectFile,
  onInspectPendingFile,
  onCreateFile,
  onRenameFile,
  onDuplicateFile,
  onRequestDeleteFile,
  onRequestDeleteFolder,
}: FileTreeProps) {
  const [isCreating, setIsCreating] = useState(false);
  const [newPath, setNewPath] = useState("");
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const [collapsedFolders, setCollapsedFolders] = useState<ReadonlySet<string>>(
    () => new Set()
  );

  const treeNodes = useMemo(
    () => buildFileTree(files, pendingOperations),
    [files, pendingOperations]
  );

  // Ensure newly created pending folders are expanded when a plan arrives
  useEffect(() => {
    if (pendingOperations.length === 0) return;
    const allFolders = new Set(collectAllFolderPaths(treeNodes));
    setCollapsedFolders((prev) => {
      const next = new Set<string>();
      for (const p of prev) {
        if (allFolders.has(p)) next.add(p);
      }
      return next;
    });
  }, [pendingOperations, treeNodes]);

  const toggleFolder = (folderPath: string) => {
    setCollapsedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(folderPath)) {
        next.delete(folderPath);
      } else {
        next.add(folderPath);
      }
      return next;
    });
  };

  const openCreateInput = (prefix = "") => {
    setLocalError(null);
    setNewPath(prefix);
    setIsCreating(true);
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    try {
      await onCreateFile(newPath);
      setNewPath("");
      setIsCreating(false);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "Could not create file.");
    }
  };

  const handleRename = async (e: FormEvent) => {
    e.preventDefault();
    if (!renamingPath) return;
    setLocalError(null);
    try {
      await onRenameFile(renamingPath, renameDraft);
      setRenamingPath(null);
      setRenameDraft("");
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "Could not rename file.");
    }
  };

  const handleDuplicate = async (sourcePath: string) => {
    setLocalError(null);
    try {
      await onDuplicateFile(sourcePath);
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : "Could not duplicate file."
      );
    }
  };

  const renderNode = (node: FileTreeNode, depth: number) => {
    const paddingLeft = 8 + depth * 12;

    if (node.kind === "folder") {
      const isCollapsed = collapsedFolders.has(node.path);
      return (
        <li key={`folder:${node.path}`}>
          <div
            style={{ paddingLeft: `${paddingLeft}px` }}
            className="group flex items-center justify-between rounded-md py-1 pr-1.5 text-xs text-slate-300 transition hover:bg-slate-800/60"
          >
            <button
              type="button"
              onClick={() => toggleFolder(node.path)}
              aria-expanded={!isCollapsed}
              className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
            >
              {isCollapsed ? (
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-500" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-500" />
              )}
              {isCollapsed ? (
                <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400/80" />
              ) : (
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-400/80" />
              )}
              <span className="truncate font-mono text-[12px] font-medium text-slate-300">
                {node.name}
              </span>
              {node.pendingCount > 0 && (
                <span className="rounded bg-indigo-500/20 px-1 text-[10px] font-semibold text-indigo-300">
                  {node.pendingCount}
                </span>
              )}
            </button>
            <div className="ml-1 flex items-center gap-0.5 opacity-0 transition group-hover:opacity-100 focus-within:opacity-100">
              <button
                type="button"
                aria-label={`Add file inside ${node.path}`}
                onClick={() => openCreateInput(`${node.path}/`) }
                className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <FilePlus2 className="h-3 w-3" />
              </button>
              <button
                type="button"
                aria-label={`Delete folder ${node.path}`}
                onClick={() => onRequestDeleteFolder(node.path)}
                className="rounded p-1 text-slate-400 hover:bg-rose-500/15 hover:text-rose-300"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
          </div>

          {!isCollapsed && node.children.length > 0 && (
            <ul className="space-y-0.5">
              {node.children.map((child) => renderNode(child, depth + 1))}
            </ul>
          )}
        </li>
      );
    }

    const isActive = node.path === activeFilePath;
    const isDirty = dirtyPaths.has(node.path);
    const isEditing = renamingPath === node.path;
    const badge = node.pendingAction ? pendingBadge(node.pendingAction) : null;

    return (
      <li key={`file:${node.path}`}>
        {isEditing ? (
          <form
            onSubmit={handleRename}
            style={{ paddingLeft: `${paddingLeft}px` }}
            className="flex items-center gap-1 py-1 pr-1"
          >
            <input
              type="text"
              aria-label={`Rename ${node.path}`}
              value={renameDraft}
              onChange={(e) => setRenameDraft(e.target.value)}
              autoFocus
              className="w-full rounded border border-indigo-500 bg-slate-950 px-1.5 py-0.5 font-mono text-xs text-slate-100 focus:outline-none"
            />
            <button
              type="submit"
              aria-label="Confirm rename"
              className="rounded p-1 text-emerald-400 hover:bg-slate-800"
            >
              <Check className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label="Cancel rename"
              onClick={() => setRenamingPath(null)}
              className="rounded p-1 text-slate-400 hover:bg-slate-800"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </form>
        ) : (
          <div
            style={{ paddingLeft: `${paddingLeft + 6}px` }}
            className={`group flex items-center justify-between rounded-md py-1.5 pr-1.5 text-xs transition ${
              isActive
                ? "bg-indigo-600/20 text-indigo-200"
                : node.isVirtualPending
                  ? "text-emerald-300/90 hover:bg-emerald-500/10"
                  : "text-slate-300 hover:bg-slate-800/70"
            }`}
          >
            <button
              type="button"
              title={node.path}
              onClick={() => {
                if (node.isVirtualPending && onInspectPendingFile) {
                  onInspectPendingFile(node.path);
                } else {
                  onSelectFile(node.path);
                }
              }}
              className="flex min-w-0 flex-1 items-center gap-2 text-left"
            >
              {renderFileIcon(node.language)}
              <span
                className={`truncate font-mono ${
                  node.pendingAction === "delete" ? "line-through opacity-75" : ""
                }`}
              >
                {node.name}
              </span>
              {isDirty && (
                <span
                  title="Unsaved changes"
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400"
                />
              )}
            </button>

            <div className="ml-1 flex items-center gap-1">
              {badge && (
                <button
                  type="button"
                  title={badge.title}
                  aria-label={`Inspect pending ${node.pendingAction} for ${node.path}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onInspectPendingFile?.(node.path);
                  }}
                  className={`rounded border px-1 font-mono text-[10px] font-bold leading-tight ${badge.className}`}
                >
                  {badge.symbol}
                </button>
              )}

              {!node.isVirtualPending && (
                <div className="flex items-center gap-0.5 opacity-0 transition group-hover:opacity-100 focus-within:opacity-100">
                  <button
                    type="button"
                    aria-label={`Rename ${node.path}`}
                    onClick={() => {
                      setLocalError(null);
                      setRenamingPath(node.path);
                      setRenameDraft(node.path);
                    }}
                    className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                  >
                    <Pencil className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    aria-label={`Duplicate ${node.path}`}
                    onClick={() => void handleDuplicate(node.path)}
                    className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                  >
                    <Copy className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete ${node.path}`}
                    onClick={() => onRequestDeleteFile(node.path)}
                    className="rounded p-1 text-slate-400 hover:bg-rose-500/15 hover:text-rose-300"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </li>
    );
  };

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2">
        <span className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
          Files ({files.length})
        </span>
        <button
          type="button"
          onClick={() => {
            if (isCreating) {
              setIsCreating(false);
            } else {
              openCreateInput("");
            }
          }}
          aria-label="New file"
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-indigo-300 transition hover:bg-indigo-500/15"
        >
          <FilePlus2 className="h-3.5 w-3.5" />
          New
        </button>
      </div>

      {isCreating && (
        <form
          onSubmit={handleCreate}
          className="border-b border-slate-800 bg-slate-950/60 p-2.5"
        >
          <input
            type="text"
            aria-label="New file path"
            value={newPath}
            onChange={(e) => setNewPath(e.target.value)}
            placeholder="src/components/Button.tsx"
            autoFocus
            className="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
          />
          <div className="mt-2 flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => {
                setIsCreating(false);
                setLocalError(null);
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

      {localError && (
        <div
          role="alert"
          className="border-b border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
        >
          {localError}
        </div>
      )}

      <ul className="flex-1 space-y-0.5 overflow-y-auto p-1.5">
        {treeNodes.length === 0 ? (
          <li className="px-3 py-6 text-center text-xs text-slate-500">
            No files in this project yet.
          </li>
        ) : (
          treeNodes.map((node) => renderNode(node, 0))
        )}
      </ul>
    </div>
  );
}
