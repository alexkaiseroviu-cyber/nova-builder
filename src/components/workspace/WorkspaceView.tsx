import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  Download,
  FolderTree,
  Pencil,
  Search,
} from "lucide-react";
import type {
  FileChangeAction,
  GenerationRecord,
} from "../../core/generation/models";
import { useApp } from "../../state/appServices";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { ErrorBanner } from "../common/ErrorBanner";
import { RenameProjectModal } from "../dashboard/RenameProjectModal";
import { CodeEditor } from "./CodeEditor";
import type { JumpToLineTarget } from "./CodeMirrorSurface";
import { type DiffInspectionTarget, DiffViewer } from "./DiffViewer";
import { EditorTabs } from "./EditorTabs";
import { FileTree } from "./FileTree";
import { GenerationPanel } from "./GenerationPanel";
import { QuickOpenModal } from "./QuickOpenModal";
import { SearchPanel } from "./SearchPanel";

type SidebarTab = "files" | "search";

export function WorkspaceView() {
  const {
    activeProject,
    setView,
    settings,
    error,
    clearError,
    renameProject,
    createFile,
    updateFile,
    renameFile,
    duplicateFile,
    deleteFile,
    deleteFolder,
    exportProjectJSON,
    applyGeneration,
  } = useApp();

  const [openTabs, setOpenTabs] = useState<string[]>([]);
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [isSaving, setIsSaving] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [deleteFileTarget, setDeleteFileTarget] = useState<string | null>(null);
  const [deleteFolderTarget, setDeleteFolderTarget] = useState<string | null>(
    null
  );
  const [exportFeedback, setExportFeedback] = useState<string | null>(null);
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>("files");
  const [quickOpenVisible, setQuickOpenVisible] = useState(false);
  const [jumpToLine, setJumpToLine] = useState<JumpToLineTarget | null>(null);

  // Phase 3 <-> Phase 4 integration state
  const [pendingGeneration, setPendingGeneration] =
    useState<GenerationRecord | null>(null);
  const [activeDiffTarget, setActiveDiffTarget] =
    useState<DiffInspectionTarget | null>(null);
  const [isApplyingFromDiff, setIsApplyingFromDiff] = useState(false);

  // Reset workspace tabs/buffers when switching projects
  useEffect(() => {
    setPendingGeneration(null);
    setActiveDiffTarget(null);
    setDrafts({});
    setJumpToLine(null);

    if (!activeProject || activeProject.files.length === 0) {
      setOpenTabs([]);
      setActiveFilePath(null);
      return;
    }

    const firstFile = activeProject.files[0];
    if (!firstFile) return;
    const preferred =
      activeProject.files.find((f) => f.path === "src/App.tsx")?.path ??
      activeProject.files.find((f) => f.path === "src/index.ts")?.path ??
      firstFile.path;
    setOpenTabs([preferred]);
    setActiveFilePath(preferred);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProject?.id]);

  // Keep openTabs and activeFilePath valid whenever activeProject.files changes
  useEffect(() => {
    if (!activeProject) return;
    const existingSet = new Set(activeProject.files.map((f) => f.path));

    setOpenTabs((prev) => {
      const filtered = prev.filter((p) => existingSet.has(p));
      if (filtered.length > 0) return filtered;
      const first = activeProject.files[0];
      if (first) {
        return [first.path];
      }
      return [];
    });

    setActiveFilePath((current) => {
      if (current && existingSet.has(current)) return current;
      return activeProject.files[0]?.path ?? null;
    });
  }, [activeProject]);

  // Global keyboard shortcuts: Cmd/Ctrl+P (Quick Open), Cmd/Ctrl+Shift+F (Project Search)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      const key = event.key.toLowerCase();
      if (key === "p" && !event.shiftKey) {
        event.preventDefault();
        setQuickOpenVisible(true);
      } else if (key === "f" && event.shiftKey) {
        event.preventDefault();
        setSidebarTab("search");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const openFileInTab = useCallback((path: string) => {
    setOpenTabs((prev) => (prev.includes(path) ? prev : [...prev, path]));
    setActiveFilePath(path);
    setActiveDiffTarget(null);
  }, []);

  const handleCloseTab = useCallback(
    (path: string) => {
      setOpenTabs((prev) => {
        const idx = prev.indexOf(path);
        const next = prev.filter((p) => p !== path);
        if (activeFilePath === path) {
          const fallback = next[Math.min(idx, next.length - 1)] ?? null;
          setActiveFilePath(fallback);
        }
        return next;
      });
    },
    [activeFilePath]
  );

  const handleCloseOtherTabs = useCallback((keepPath: string) => {
    setOpenTabs([keepPath]);
    setActiveFilePath(keepPath);
  }, []);

  const pendingOperations = useMemo(
    () => pendingGeneration?.operations ?? [],
    [pendingGeneration]
  );

  const pendingActionsByPath = useMemo(() => {
    const map = new Map<string, FileChangeAction>();
    for (const op of pendingOperations) {
      map.set(op.path, op.action);
    }
    return map;
  }, [pendingOperations]);

  const activeFile = useMemo(
    () =>
      activeProject?.files.find((f) => f.path === activeFilePath) ?? null,
    [activeProject, activeFilePath]
  );

  const dirtyPaths = useMemo(() => {
    const set = new Set<string>();
    if (!activeProject) return set;
    for (const file of activeProject.files) {
      const draft = drafts[file.path];
      if (draft !== undefined && draft !== file.content) {
        set.add(file.path);
      }
    }
    return set;
  }, [activeProject, drafts]);

  const activeDraft = activeFile
    ? (drafts[activeFile.path] ?? activeFile.content)
    : "";
  const isActiveDirty = activeFile ? dirtyPaths.has(activeFile.path) : false;

  const handleInspectPendingPath = useCallback(
    (path: string) => {
      if (!pendingGeneration) return;
      const op = pendingGeneration.operations.find((o) => o.path === path);
      if (!op) return;
      const existingFile = activeProject?.files.find((f) => f.path === path);
      const snap = pendingGeneration.snapshots.find((s) => s.path === path);
      const oldContent =
        existingFile !== undefined
          ? (drafts[path] ?? existingFile.content)
          : (snap?.previousContent ?? null);
      const newContent =
        op.action === "delete" ? null : (op.content ?? snap?.nextContent ?? "");

      setActiveDiffTarget({
        path,
        action: op.action,
        oldContent,
        newContent,
        rationale: op.rationale,
        source: "pending",
        sourceLabel: "Pending AI Plan",
        recordId: pendingGeneration.id,
      });
    },
    [activeProject, drafts, pendingGeneration]
  );

  const syncAfterGenerationChange = useCallback((record: GenerationRecord) => {
    const touchedPaths = new Set<string>([
      ...record.operations.map((o) => o.path),
      ...record.snapshots.map((s) => s.path),
    ]);
    // Purge stale unsaved drafts for any file modified/created/deleted/restored by AI
    setDrafts((prev) => {
      const next = { ...prev };
      for (const path of touchedPaths) {
        delete next[path];
      }
      return next;
    });
    setActiveDiffTarget((current) =>
      current && current.source === "pending" ? null : current
    );
  }, []);

  const handleApplyPendingFromDiff = useCallback(async () => {
    if (!pendingGeneration || isApplyingFromDiff) return;
    setIsApplyingFromDiff(true);
    try {
      const { record } = await applyGeneration(pendingGeneration.id);
      setPendingGeneration(null);
      syncAfterGenerationChange(record);
      const firstChanged = record.operations.find((op) => op.action !== "delete");
      if (firstChanged) {
        openFileInTab(firstChanged.path);
      }
    } finally {
      setIsApplyingFromDiff(false);
    }
  }, [
    applyGeneration,
    isApplyingFromDiff,
    openFileInTab,
    pendingGeneration,
    syncAfterGenerationChange,
  ]);

  const handleSaveActiveFile = useCallback(async () => {
    if (!activeProject || !activeFile) return;
    const nextContent = drafts[activeFile.path] ?? activeFile.content;
    setIsSaving(true);
    try {
      await updateFile(activeProject.id, activeFile.path, nextContent);
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[activeFile.path];
        return next;
      });
    } finally {
      setIsSaving(false);
    }
  }, [activeProject, activeFile, drafts, updateFile]);

  const handlePendingRecordChange = useCallback(
    (rec: GenerationRecord | null) => {
      setPendingGeneration(rec);
      if (!rec) {
        setActiveDiffTarget((curr) =>
          curr?.source === "pending" ? null : curr
        );
      }
    },
    []
  );

  const handleJumpToMatch = useCallback(
    (path: string, line: number) => {
      openFileInTab(path);
      setJumpToLine({ line, token: Date.now() + Math.random() });
    },
    [openFileInTab]
  );

  const quickOpenItems = useMemo(() => {
    if (!activeProject) return [];
    const items: {
      path: string;
      pendingAction?: FileChangeAction;
      isVirtualPending?: boolean;
    }[] = activeProject.files.map((f) => ({
      path: f.path,
      pendingAction: pendingActionsByPath.get(f.path),
      isVirtualPending: false,
    }));
    const existingSet = new Set(activeProject.files.map((f) => f.path));
    for (const op of pendingOperations) {
      if (op.action === "create" && !existingSet.has(op.path)) {
        items.push({
          path: op.path,
          pendingAction: "create",
          isVirtualPending: true,
        });
      }
    }
    return items.sort((a, b) => a.path.localeCompare(b.path));
  }, [activeProject, pendingActionsByPath, pendingOperations]);

  if (!activeProject) {
    return (
      <main className="mx-auto flex max-w-2xl flex-1 flex-col items-center justify-center px-4 py-20 text-center">
        <h1 className="text-lg font-semibold text-white">No project open</h1>
        <p className="mt-2 text-sm text-slate-400">
          Select or create a project from the Dashboard to open the workspace.
        </p>
        <button
          type="button"
          onClick={() => setView("dashboard")}
          className="mt-5 inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Projects
        </button>
      </main>
    );
  }

  const handleExport = async () => {
    const json = await exportProjectJSON(activeProject.id);
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${activeProject.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")}-nova-project.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setExportFeedback("Project JSON exported.");
    window.setTimeout(() => setExportFeedback(null), 3000);
  };

  return (
    <main className="flex min-h-0 flex-1 flex-col">
      {/* Workspace top bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-slate-900/70 px-4 py-2.5">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setView("dashboard")}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-800 hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Projects
          </button>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-semibold text-white">
                {activeProject.name}
              </h1>
              <span className="rounded bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-slate-300">
                {activeProject.metadata.framework}
              </span>
            </div>
            {activeProject.description && (
              <p className="text-xs text-slate-400">
                {activeProject.description}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          {exportFeedback && (
            <span className="text-xs text-emerald-400">{exportFeedback}</span>
          )}
          <button
            type="button"
            onClick={() => setQuickOpenVisible(true)}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800"
          >
            <Search className="h-3.5 w-3.5 text-indigo-400" />
            Quick Open
            <kbd className="hidden rounded bg-slate-800 px-1 py-0.5 font-mono text-[10px] text-slate-400 sm:inline">
              ⌘P
            </kbd>
          </button>
          <button
            type="button"
            onClick={() => setRenameOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800"
          >
            <Pencil className="h-3.5 w-3.5" />
            Rename
          </button>
          <button
            type="button"
            onClick={() => void handleExport()}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800"
          >
            <Download className="h-3.5 w-3.5" />
            Export JSON
          </button>
        </div>
      </div>

      {error && (
        <div className="px-4 pt-3">
          <ErrorBanner message={error} onDismiss={clearError} />
        </div>
      )}

      {/* Three-pane studio layout */}
      <div className="flex min-h-0 flex-1 flex-col xl:flex-row">
        {/* Left Sidebar: Files / Search tabs */}
        <aside
          aria-label="Project explorer"
          className="flex w-full shrink-0 flex-col border-b border-slate-800 bg-slate-900/50 xl:w-64 xl:border-r xl:border-b-0"
        >
          <div
            role="tablist"
            aria-label="Explorer sidebar tabs"
            className="flex items-center border-b border-slate-800 px-2 pt-1.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={sidebarTab === "files"}
              onClick={() => setSidebarTab("files")}
              className={`inline-flex flex-1 items-center justify-center gap-1.5 border-b-2 px-2 py-1.5 text-xs font-medium transition ${
                sidebarTab === "files"
                  ? "border-indigo-500 text-indigo-300"
                  : "border-transparent text-slate-400 hover:text-slate-200"
              }`}
            >
              <FolderTree className="h-3.5 w-3.5" />
              Files
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sidebarTab === "search"}
              onClick={() => setSidebarTab("search")}
              className={`inline-flex flex-1 items-center justify-center gap-1.5 border-b-2 px-2 py-1.5 text-xs font-medium transition ${
                sidebarTab === "search"
                  ? "border-indigo-500 text-indigo-300"
                  : "border-transparent text-slate-400 hover:text-slate-200"
              }`}
            >
              <Search className="h-3.5 w-3.5" />
              Search
            </button>
          </div>

          {sidebarTab === "files" ? (
            <FileTree
              files={activeProject.files}
              activeFilePath={activeFilePath}
              dirtyPaths={dirtyPaths}
              pendingOperations={pendingOperations}
              onSelectFile={openFileInTab}
              onInspectPendingFile={handleInspectPendingPath}
              onCreateFile={async (path) => {
                const updated = await createFile(activeProject.id, path, "");
                const created = updated.files.find(
                  (f) => f.path === path.trim().replace(/^\/+/, "")
                );
                if (created) openFileInTab(created.path);
              }}
              onRenameFile={async (oldPath, newPath) => {
                const updated = await renameFile(
                  activeProject.id,
                  oldPath,
                  newPath
                );
                const normalized = newPath.trim().replace(/^\/+/, "");
                const renamed = updated.files.find((f) => f.path === normalized);
                const nextPath = renamed ? renamed.path : normalized;

                setOpenTabs((prev) =>
                  prev.map((p) => (p === oldPath ? nextPath : p))
                );
                if (activeFilePath === oldPath) {
                  setActiveFilePath(nextPath);
                }
                setDrafts((prev) => {
                  if (prev[oldPath] === undefined) return prev;
                  const next = { ...prev };
                  next[nextPath] = prev[oldPath];
                  delete next[oldPath];
                  return next;
                });
              }}
              onDuplicateFile={async (sourcePath) => {
                const { duplicatedPath } = await duplicateFile(
                  activeProject.id,
                  sourcePath
                );
                openFileInTab(duplicatedPath);
              }}
              onRequestDeleteFile={(path) => setDeleteFileTarget(path)}
              onRequestDeleteFolder={(folderPath) =>
                setDeleteFolderTarget(folderPath)
              }
            />
          ) : (
            <SearchPanel
              files={activeProject.files}
              drafts={drafts}
              onJumpToMatch={handleJumpToMatch}
            />
          )}
        </aside>

        {/* Center Pane: Tabs + CodeEditor OR DiffViewer */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <EditorTabs
            openTabs={openTabs}
            activeFilePath={activeDiffTarget ? null : activeFilePath}
            dirtyPaths={dirtyPaths}
            pendingActionsByPath={pendingActionsByPath}
            onSelectTab={openFileInTab}
            onCloseTab={handleCloseTab}
            onCloseOtherTabs={handleCloseOtherTabs}
          />

          {activeDiffTarget ? (
            <DiffViewer
              target={activeDiffTarget}
              isApplying={isApplyingFromDiff}
              onBackToEditor={() => setActiveDiffTarget(null)}
              onApplyPending={
                activeDiffTarget.source === "pending"
                  ? handleApplyPendingFromDiff
                  : undefined
              }
              onDiscardPending={
                activeDiffTarget.source === "pending"
                  ? () => {
                      setPendingGeneration(null);
                      setActiveDiffTarget(null);
                    }
                  : undefined
              }
            />
          ) : (
            <CodeEditor
              file={activeFile}
              draftContent={activeDraft}
              isDirty={isActiveDirty}
              isSaving={isSaving}
              fontSize={settings.editorFontSize}
              jumpToLine={jumpToLine}
              pendingAction={
                activeFile ? pendingActionsByPath.get(activeFile.path) : undefined
              }
              onInspectPendingDiff={
                activeFile
                  ? () => handleInspectPendingPath(activeFile.path)
                  : undefined
              }
              onChange={(nextContent) => {
                if (!activeFile) return;
                setDrafts((prev) => ({
                  ...prev,
                  [activeFile.path]: nextContent,
                }));
              }}
              onSave={handleSaveActiveFile}
            />
          )}
        </div>

        {/* Right Pane: AI Builder / Generation Panel */}
        <GenerationPanel
          projectId={activeProject.id}
          activeFilePath={activeFilePath}
          pendingRecord={pendingGeneration}
          onPendingRecordChange={handlePendingRecordChange}
          onSelectFile={openFileInTab}
          onInspectDiff={(target) => setActiveDiffTarget(target)}
          onGenerationApplied={syncAfterGenerationChange}
          onGenerationRolledBack={syncAfterGenerationChange}
        />
      </div>

      <QuickOpenModal
        open={quickOpenVisible}
        items={quickOpenItems}
        onClose={() => setQuickOpenVisible(false)}
        onSelect={(item) => {
          if (item.isVirtualPending) {
            handleInspectPendingPath(item.path);
          } else {
            openFileInTab(item.path);
          }
        }}
      />

      <RenameProjectModal
        project={renameOpen ? activeProject : null}
        onClose={() => setRenameOpen(false)}
        onRename={async (projectId, nextName) => {
          await renameProject(projectId, nextName);
        }}
      />

      <ConfirmDialog
        open={deleteFileTarget !== null}
        title="Delete File"
        description={`Permanently delete "${deleteFileTarget ?? ""}" from "${activeProject.name}"?`}
        confirmLabel="Delete File"
        onCancel={() => setDeleteFileTarget(null)}
        onConfirm={async () => {
          if (!deleteFileTarget) return;
          const pathToRemove = deleteFileTarget;
          await deleteFile(activeProject.id, pathToRemove);
          setDrafts((prev) => {
            const next = { ...prev };
            delete next[pathToRemove];
            return next;
          });
          setOpenTabs((prev) => prev.filter((p) => p !== pathToRemove));
          setDeleteFileTarget(null);
        }}
      />

      <ConfirmDialog
        open={deleteFolderTarget !== null}
        title="Delete Folder"
        description={`Permanently delete folder "${deleteFolderTarget ?? ""}" and all files inside it from "${activeProject.name}"?`}
        confirmLabel="Delete Folder"
        onCancel={() => setDeleteFolderTarget(null)}
        onConfirm={async () => {
          if (!deleteFolderTarget) return;
          const folderToRemove = deleteFolderTarget;
          const { deletedPaths } = await deleteFolder(
            activeProject.id,
            folderToRemove
          );
          const removedSet = new Set(deletedPaths);
          setDrafts((prev) => {
            const next = { ...prev };
            for (const p of removedSet) delete next[p];
            return next;
          });
          setOpenTabs((prev) => prev.filter((p) => !removedSet.has(p)));
          setDeleteFolderTarget(null);
        }}
      />
    </main>
  );
}
