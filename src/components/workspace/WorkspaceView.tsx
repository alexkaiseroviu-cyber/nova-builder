import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft, Download, Pencil } from "lucide-react";
import { useApp } from "../../state/appServices";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { ErrorBanner } from "../common/ErrorBanner";
import { RenameProjectModal } from "../dashboard/RenameProjectModal";
import { GenerationPanel } from "./GenerationPanel";
import { CodeEditor } from "./CodeEditor";
import { FileTree } from "./FileTree";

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
    deleteFile,
    exportProjectJSON,
  } = useApp();

  const [activeFilePath, setActiveFilePath] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [isSaving, setIsSaving] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [deleteFileTarget, setDeleteFileTarget] = useState<string | null>(null);
  const [exportFeedback, setExportFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (!activeProject) {
      setActiveFilePath(null);
      setDrafts({});
      return;
    }
    setActiveFilePath((current) => {
      if (current && activeProject.files.some((f) => f.path === current)) {
        return current;
      }
      return activeProject.files[0]?.path ?? null;
    });
  }, [activeProject]);

  const activeFile = useMemo(
    () => activeProject?.files.find((f) => f.path === activeFilePath) ?? null,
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

  const currentDraftContent =
    activeFile !== null
      ? (drafts[activeFile.path] ?? activeFile.content)
      : "";

  const isCurrentDirty =
    activeFile !== null && dirtyPaths.has(activeFile.path);

  const handleSaveActiveFile = useCallback(async () => {
    if (!activeProject || !activeFile) return;
    const nextContent = drafts[activeFile.path] ?? activeFile.content;
    setIsSaving(true);
    try {
      await updateFile(activeProject.id, activeFile.path, nextContent);
      setDrafts((prev) => {
        const copy = { ...prev };
        delete copy[activeFile.path];
        return copy;
      });
    } finally {
      setIsSaving(false);
    }
  }, [activeProject, activeFile, drafts, updateFile]);

  const handleCreateFile = async (rawPath: string) => {
    if (!activeProject) return;
    const updated = await createFile(activeProject.id, rawPath, "");
    const created = updated.files.find(
      (f) => f.path === rawPath.trim().replace(/^\/+/, "")
    );
    if (created) {
      setActiveFilePath(created.path);
    }
  };

  const handleRenameFile = async (oldPath: string, newPath: string) => {
    if (!activeProject) return;
    await renameFile(activeProject.id, oldPath, newPath);
    setDrafts((prev) => {
      if (!(oldPath in prev)) return prev;
      const copy = { ...prev };
      const val = copy[oldPath];
      delete copy[oldPath];
      if (val !== undefined) {
        copy[newPath.trim().replace(/^\/+/, "")] = val;
      }
      return copy;
    });
    if (activeFilePath === oldPath) {
      setActiveFilePath(newPath.trim().replace(/^\/+/, ""));
    }
  };

  const handleConfirmDeleteFile = async () => {
    if (!activeProject || !deleteFileTarget) return;
    const target = deleteFileTarget;
    await deleteFile(activeProject.id, target);
    setDrafts((prev) => {
      const copy = { ...prev };
      delete copy[target];
      return copy;
    });
    setDeleteFileTarget(null);
  };

  const handleExport = async () => {
    if (!activeProject) return;
    const json = await exportProjectJSON(activeProject.id);
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${activeProject.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")}.nova-project.json`;
    link.click();
    URL.revokeObjectURL(url);
    setExportFeedback("Exported portable JSON bundle.");
    setTimeout(() => setExportFeedback(null), 3000);
  };

  if (!activeProject) {
    return (
      <main className="mx-auto max-w-2xl px-6 py-16 text-center">
        <h1 className="text-lg font-semibold text-white">No active project</h1>
        <p className="mt-2 text-sm text-slate-400">
          Select or create a project from the dashboard to open the workspace.
        </p>
        <button
          type="button"
          onClick={() => setView("dashboard")}
          className="mt-5 inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Dashboard
        </button>
      </main>
    );
  }

  return (
    <div className="flex h-[calc(100vh-3.5rem)] flex-col">
      {/* Workspace sub-header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-slate-900/80 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={() => setView("dashboard")}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Dashboard
          </button>

          <div className="flex min-w-0 items-center gap-2">
            <h1 className="truncate text-sm font-semibold text-white">
              {activeProject.name}
            </h1>
            <button
              type="button"
              onClick={() => setRenameOpen(true)}
              aria-label="Rename active project"
              className="rounded p-1 text-slate-400 transition hover:bg-slate-800 hover:text-white"
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
            <span className="hidden rounded bg-slate-800 px-2 py-0.5 text-[11px] text-cyan-300 sm:inline-block">
              {activeProject.metadata.framework}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {exportFeedback && (
            <span className="text-xs text-emerald-400">{exportFeedback}</span>
          )}
          <button
            type="button"
            onClick={() => void handleExport()}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
          >
            <Download className="h-3.5 w-3.5" />
            Export JSON
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3">
          <ErrorBanner message={error} onDismiss={clearError} />
        </div>
      )}

      {/* Three-pane responsive workspace */}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <FileTree
          files={activeProject.files}
          activePath={activeFilePath}
          dirtyPaths={dirtyPaths}
          onSelectFile={setActiveFilePath}
          onCreateFile={handleCreateFile}
          onRenameFile={handleRenameFile}
          onRequestDeleteFile={setDeleteFileTarget}
        />

        <CodeEditor
          file={activeFile}
          draftContent={currentDraftContent}
          isDirty={isCurrentDirty}
          isSaving={isSaving}
          fontSize={settings.editorFontSize}
          onChange={(nextContent) => {
            if (!activeFile) return;
            setDrafts((prev) => ({ ...prev, [activeFile.path]: nextContent }));
          }}
          onSave={handleSaveActiveFile}
        />

        <GenerationPanel
          projectId={activeProject.id}
          activeFilePath={activeFilePath}
          onSelectFile={setActiveFilePath}
        />
      </div>

      <RenameProjectModal
        project={renameOpen ? activeProject : null}
        onClose={() => setRenameOpen(false)}
        onRename={async (id, name) => {
          await renameProject(id, name);
        }}
      />

      <ConfirmDialog
        open={deleteFileTarget !== null}
        title="Delete File"
        description={
          deleteFileTarget
            ? `Permanently delete "${deleteFileTarget}" from "${activeProject.name}"?`
            : ""
        }
        confirmLabel="Delete File"
        destructive
        onConfirm={() => void handleConfirmDeleteFile()}
        onCancel={() => setDeleteFileTarget(null)}
      />
    </div>
  );
}
