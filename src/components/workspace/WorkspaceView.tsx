import { ApiExplorerPanel } from "./ApiExplorerPanel";
import { DatabaseSchemaPanel } from "./DatabaseSchemaPanel";
import { BuildDeployPanel } from "./BuildDeployPanel";
import { EnvAndDepsPanel } from "./EnvAndDepsPanel";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  Download,
  Eye,
  FolderTree,
  Bug,
  GitBranch,
  Hammer,
  MousePointerClick,
  Rocket,
  Pencil,
  Play,
  RotateCw,
  Search,
  Database,
  Server,
  Sliders,
  Sparkles,
  Square,
  Terminal,
} from "lucide-react";
import type {
  FileChangeAction,
  GenerationRecord,
} from "../../core/generation/models";
import { useApp } from "../../state/appServices";
import { PluginWorkspaceExtensions } from "../plugins/PluginUIExtensions";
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
import { detectProjectRuntime } from "../../core/runtime/compatibility";
import {
  createIdleRuntimeStatus,
  type PreviewViewport,
  type RuntimeDiagnostic,
  type RuntimeLogEntry,
  type RuntimeStatusSnapshot,
} from "../../core/runtime/contracts";
import {
  appendBounded,
  buildAIRepairPrompt,
  MAX_RUNTIME_DIAGNOSTICS,
  MAX_RUNTIME_LOGS,
} from "../../core/runtime/diagnostics";
import {
  DiagnosticsConsolePanel,
} from "./DiagnosticsConsolePanel";
import {
  type BrowserDiagnosticPayload,
  LivePreviewPanel,
} from "./LivePreviewPanel";
import { VisualEditorPanel } from "../visual-editor/VisualEditorPanel";
import { GitPanel } from "../git/GitPanel";
import { DebugVerificationPanel } from "../debugging/DebugVerificationPanel";
import type { GitStatus } from "../../core/git/contracts";
import { SearchPanel } from "./SearchPanel";
import {
  dismissInterruptedTask,
  getInterruptedTasks,
  listDraftBuffers,
  clearDraftBuffer,
  type ActiveTaskEntry,
  type DraftBufferEntry,
} from "../../core/resilience/taskJournal";

type SidebarTab = "files" | "search";
type RightPanelMode = "ai" | "preview" | "visual" | "api" | "database" | "env" | "build" | "deploy" | "git" | "debug";

export function WorkspaceView() {
  const {
    activeProject,
    pluginRuntime,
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
    gatewayHealth,
    runtimeClient,
    updateRuntimePreferences,
    exportProjectJSON,
    applyGeneration,
    gatewayClient,
    gitClient,
    verificationClient,
    replaceProjectFiles,
  } = useApp();

  const [openTabs, setOpenTabs] = useState<string[]>([]);
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [interruptedTasks, setInterruptedTasks] = useState<ActiveTaskEntry[]>([]);
  const [recoverableDrafts, setRecoverableDrafts] = useState<DraftBufferEntry[]>([]);

  useEffect(() => {
    if (!activeProject) return;
    setInterruptedTasks(getInterruptedTasks(activeProject.id));
    setRecoverableDrafts(listDraftBuffers(activeProject.id));
  }, [activeProject]);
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

  // Phase 5: Local Runtime, Live Preview & Diagnostics state
  const [rightPanelMode, setRightPanelMode] = useState<RightPanelMode>("ai");
  const [gitHeaderStatus, setGitHeaderStatus] = useState<GitStatus | null>(null);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [viewport, setViewport] = useState<PreviewViewport>("desktop");
  const [runtimeStatus, setRuntimeStatus] = useState<RuntimeStatusSnapshot>(() =>
    createIdleRuntimeStatus(activeProject?.id ?? "")
  );
  const [runtimeLogs, setRuntimeLogs] = useState<RuntimeLogEntry[]>([]);
  const [runtimeDiagnostics, setRuntimeDiagnostics] = useState<RuntimeDiagnostic[]>([]);
  const [isRuntimeBusy, setIsRuntimeBusy] = useState(false);
  const [projectEnvVars, setProjectEnvVars] = useState<Record<string, string>>({});
  const [repairPrompt, setRepairPrompt] = useState<{ id: number; prompt: string } | null>(null);

  // Reset workspace tabs/buffers when switching projects
  useEffect(() => {
    setPendingGeneration(null);
    setActiveDiffTarget(null);
    setDrafts({});
    setJumpToLine(null);
    setRepairPrompt(null);
    const prefs = activeProject?.metadata.runtimePreferences;
    setRightPanelMode(prefs?.lastRightPanel === "preview" ? "preview" : "ai");
    setConsoleOpen(Boolean(prefs?.consoleOpen));
    setViewport(prefs?.viewport ?? "desktop");
    setRuntimeStatus(createIdleRuntimeStatus(activeProject?.id ?? ""));
    setRuntimeLogs([]);
    setRuntimeDiagnostics([]);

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

  // Unified file snapshots for the right-pane workspace panels, memoized so
  // they are not rebuilt on every render. runtimeFiles merges unsaved editor
  // drafts (Build / Deploy); savedRuntimeFiles keeps the persisted content
  // (API / DB / Env), preserving each panel's existing inputs.
  const runtimeFiles = useMemo(
    () =>
      activeProject?.files.map((f) => ({
        path: f.path,
        content: drafts[f.path] ?? f.content,
      })) ?? [],
    [activeProject, drafts]
  );
  const savedRuntimeFiles = useMemo(
    () =>
      activeProject?.files.map((f) => ({ path: f.path, content: f.content })) ??
      [],
    [activeProject]
  );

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

  const runtimeCompatibility = useMemo(
    () => detectProjectRuntime(activeProject?.files ?? []),
    [activeProject?.files]
  );

  const activeProjectId = activeProject?.id ?? null;

  // Load runtime status & subscribe to SSE events when gateway is online
  useEffect(() => {
    if (!activeProjectId || !gatewayHealth.online) return;
    const projectId = activeProjectId;
    const controller = new AbortController();

    void runtimeClient
      .getStatus(projectId)
      .then((payload) => {
        if (controller.signal.aborted) return;
        setRuntimeStatus(payload.status);
        setRuntimeLogs(payload.logs);
        setRuntimeDiagnostics(payload.diagnostics);
      })
      .catch(() => {
        // Ignore if gateway became unreachable
      });

    void runtimeClient.subscribeEvents(
      projectId,
      {
        onEvent: (event) => {
          if (event.type === "status") {
            setRuntimeStatus(event.status);
          } else if (event.type === "log") {
            setRuntimeLogs((prev) =>
              appendBounded(prev, event.log, MAX_RUNTIME_LOGS)
            );
          } else if (event.type === "diagnostic") {
            setRuntimeDiagnostics((prev) =>
              appendBounded(prev, event.diagnostic, MAX_RUNTIME_DIAGNOSTICS)
            );
          }
        },
      },
      controller.signal
    );

    return () => {
      controller.abort();
    };
  }, [activeProjectId, gatewayHealth.online, runtimeClient]);

  const syncRunningRuntime = useCallback(
    async (
      projectId: string,
      files: { path: string; content: string }[],
      deletedPaths: string[] = []
    ) => {
      if (
        !gatewayHealth.online ||
        (runtimeStatus.state !== "running" && runtimeStatus.state !== "reloading")
      ) {
        return;
      }
      try {
        const res = await runtimeClient.syncFiles(projectId, files, deletedPaths);
        setRuntimeStatus(res.status);
      } catch {
        // Non-fatal if runtime stopped concurrently
      }
    },
    [gatewayHealth.online, runtimeClient, runtimeStatus.state]
  );

  const handleStartRuntime = useCallback(async (mode?: "frontend" | "backend" | "fullstack") => {
    if (!activeProject || isRuntimeBusy) return;
    setIsRuntimeBusy(true);
    setRightPanelMode(mode === "backend" ? "api" : "preview");
    try {
      const payload = await runtimeClient.start(
        activeProject.id,
        activeProject.files.map((f) => ({ path: f.path, content: f.content })),
        {
          ...(mode ? { mode } : {}),
          ...(Object.keys(projectEnvVars).length > 0 ? { envVars: projectEnvVars } : {}),
        }
      );
      setRuntimeStatus(payload.status);
      setRuntimeLogs(payload.logs);
      setRuntimeDiagnostics(payload.diagnostics);
      if (payload.status.state === "failed") {
        setConsoleOpen(true);
      }
    } catch (err) {
      setConsoleOpen(true);
      setRuntimeStatus((prev) => ({
        ...prev,
        state: "failed",
        error: {
          code: "gateway_unreachable",
          message:
            err instanceof Error ? err.message : "Failed to start local runtime.",
          retryable: true,
        },
      }));
    } finally {
      setIsRuntimeBusy(false);
    }
  }, [activeProject, isRuntimeBusy, projectEnvVars, runtimeClient]);

  const handleRestartService = useCallback(async (service: "frontend" | "backend") => {
    if (!activeProject || isRuntimeBusy) return;
    setIsRuntimeBusy(true);
    try {
      const payload = await runtimeClient.restartService(
        activeProject.id,
        service,
        activeProject.files.map((f) => ({ path: f.path, content: f.content })),
        Object.keys(projectEnvVars).length > 0 ? { envVars: projectEnvVars } : undefined
      );
      setRuntimeStatus(payload.status);
      setRuntimeLogs(payload.logs);
      setRuntimeDiagnostics(payload.diagnostics);
    } finally {
      setIsRuntimeBusy(false);
    }
  }, [activeProject, isRuntimeBusy, projectEnvVars, runtimeClient]);

  const handleStopRuntime = useCallback(async () => {
    if (!activeProject || isRuntimeBusy) return;
    setIsRuntimeBusy(true);
    try {
      const payload = await runtimeClient.stop(activeProject.id);
      setRuntimeStatus(payload.status);
      setRuntimeLogs(payload.logs);
      setRuntimeDiagnostics(payload.diagnostics);
    } finally {
      setIsRuntimeBusy(false);
    }
  }, [activeProject, isRuntimeBusy, runtimeClient]);

  const handleRestartRuntime = useCallback(async () => {
    if (!activeProject || isRuntimeBusy) return;
    setIsRuntimeBusy(true);
    setRightPanelMode("preview");
    try {
      const payload = await runtimeClient.restart(
        activeProject.id,
        activeProject.files.map((f) => ({ path: f.path, content: f.content })),
        Object.keys(projectEnvVars).length > 0 ? { envVars: projectEnvVars } : undefined
      );
      setRuntimeStatus(payload.status);
      setRuntimeLogs(payload.logs);
      setRuntimeDiagnostics(payload.diagnostics);
    } finally {
      setIsRuntimeBusy(false);
    }
  }, [activeProject, isRuntimeBusy, projectEnvVars, runtimeClient]);

  const handleBrowserDiagnostic = useCallback(
    (payload: BrowserDiagnosticPayload) => {
      if (!activeProject || !runtimeStatus.previewToken) return;
      void runtimeClient
        .reportBrowserDiagnostic({
          projectId: activeProject.id,
          token: runtimeStatus.previewToken,
          ...payload,
        })
        .catch(() => {
          // Ignore transient network errors
        });
    },
    [activeProject, runtimeClient, runtimeStatus.previewToken]
  );

  const handleFixWithAI = useCallback(
    (selectedDiagnostics: RuntimeDiagnostic[]) => {
      if (selectedDiagnostics.length === 0) return;
      const promptText = buildAIRepairPrompt(selectedDiagnostics, activeFilePath);
      setRepairPrompt({ id: Date.now(), prompt: promptText });
      setRightPanelMode("ai");
    },
    [activeFilePath]
  );

  const handleViewportChange = useCallback(
    (nextViewport: PreviewViewport) => {
      setViewport(nextViewport);
      if (activeProject) {
        void updateRuntimePreferences(activeProject.id, { viewport: nextViewport });
      }
    },
    [activeProject, updateRuntimePreferences]
  );

  const handleRightPanelModeChange = useCallback(
    (mode: RightPanelMode) => {
      setRightPanelMode(mode);
      if (activeProject) {
        void updateRuntimePreferences(activeProject.id, { lastRightPanel: mode });
      }
    },
    [activeProject, updateRuntimePreferences]
  );

  const handleToggleConsole = useCallback(() => {
    setConsoleOpen((prev) => {
      const next = !prev;
      if (activeProject) {
        void updateRuntimePreferences(activeProject.id, { consoleOpen: next });
      }
      return next;
    });
  }, [activeProject, updateRuntimePreferences]);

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
    if (activeProject) {
      const updatedFiles = record.operations
        .filter((op) => op.action !== "delete" && typeof op.content === "string")
        .map((op) => ({ path: op.path, content: op.content! }));
      const deletedPaths = record.operations
        .filter((op) => op.action === "delete")
        .map((op) => op.path);
      void syncRunningRuntime(activeProject.id, updatedFiles, deletedPaths);
    }
  }, [activeProject, syncRunningRuntime]);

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
      await syncRunningRuntime(activeProject.id, [
        { path: activeFile.path, content: nextContent },
      ]);
    } finally {
      setIsSaving(false);
    }
  }, [activeProject, activeFile, drafts, updateFile, syncRunningRuntime]);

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
              {gitHeaderStatus?.initialized && (
                <button
                  type="button"
                  onClick={() => handleRightPanelModeChange("git")}
                  className="inline-flex items-center gap-1 rounded border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 text-[10px] font-medium text-indigo-200 hover:bg-indigo-500/20"
                  title="Open Git Source Control"
                >
                  <GitBranch className="h-2.5 w-2.5" />
                  {gitHeaderStatus.branch}
                  {!gitHeaderStatus.clean && (
                    <span className="text-amber-300">
                      •{gitHeaderStatus.staged.length + gitHeaderStatus.unstaged.length + gitHeaderStatus.untracked.length}
                    </span>
                  )}
                </button>
              )}
            </div>
            {activeProject.description && (
              <p className="text-xs text-slate-400">
                {activeProject.description}
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Phase 5 Runtime Controls */}
          <div className="flex items-center gap-1.5 rounded-md border border-slate-800 bg-slate-950/70 px-2 py-1">
            <span
              data-testid="runtime-status-badge"
              className={
                "inline-flex items-center gap-1.5 text-[11px] font-medium capitalize " +
                (runtimeStatus.state === "running"
                  ? "text-emerald-300"
                  : runtimeStatus.state === "failed"
                    ? "text-rose-300"
                    : runtimeStatus.state === "starting" ||
                        runtimeStatus.state === "preparing" ||
                        runtimeStatus.state === "reloading"
                      ? "text-indigo-300"
                      : "text-slate-400")
              }
            >
              <span
                className={
                  "h-1.5 w-1.5 rounded-full " +
                  (runtimeStatus.state === "running"
                    ? "bg-emerald-400"
                    : runtimeStatus.state === "failed"
                      ? "bg-rose-400"
                      : runtimeStatus.state === "starting" ||
                          runtimeStatus.state === "preparing" ||
                          runtimeStatus.state === "reloading"
                        ? "animate-pulse bg-indigo-400"
                        : "bg-slate-500")
                }
              />
              {runtimeStatus.state}
            </span>

            {runtimeStatus.state === "running" ||
            runtimeStatus.state === "reloading" ||
            runtimeStatus.state === "starting" ||
            runtimeStatus.state === "preparing" ? (
              <>
                <button
                  type="button"
                  onClick={() => void handleStopRuntime()}
                  disabled={isRuntimeBusy}
                  className="inline-flex items-center gap-1 rounded bg-rose-600/90 px-2 py-0.5 text-[11px] font-medium text-white transition hover:bg-rose-500 disabled:opacity-50"
                >
                  <Square className="h-2.5 w-2.5" />
                  Stop
                </button>
                <button
                  type="button"
                  onClick={() => void handleRestartRuntime()}
                  disabled={isRuntimeBusy}
                  title="Restart local runtime"
                  className="inline-flex items-center gap-1 rounded bg-slate-800 px-2 py-0.5 text-[11px] text-slate-200 transition hover:bg-slate-700 disabled:opacity-50"
                >
                  <RotateCw className="h-2.5 w-2.5" />
                  Restart
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => void handleStartRuntime()}
                disabled={
                  isRuntimeBusy ||
                  !gatewayHealth.online ||
                  !runtimeCompatibility.supported
                }
                title={
                  !gatewayHealth.online
                    ? "Start local gateway (npm run dev:all) to run"
                    : !runtimeCompatibility.supported
                      ? runtimeCompatibility.issues[0] ?? "Unsupported project"
                      : "Run project in isolated local runtime"
                }
                className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-0.5 text-[11px] font-medium text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Play className="h-2.5 w-2.5" />
                Run
              </button>
            )}
          </div>

          <div
            role="group"
            aria-label="Right workspace panel"
            className="flex items-center rounded-md border border-slate-800 bg-slate-950 p-0.5"
          >
            <button
              type="button"
              aria-pressed={rightPanelMode === "ai"}
              onClick={() => handleRightPanelModeChange("ai")}
              className={
                "inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition " +
                (rightPanelMode === "ai"
                  ? "bg-indigo-600 text-white"
                  : "text-slate-400 hover:text-slate-200")
              }
            >
              <Sparkles className="h-3 w-3" />
              AI Builder
            </button>
            <button
              type="button"
              aria-pressed={rightPanelMode === "preview"}
              onClick={() => handleRightPanelModeChange("preview")}
              className={
                "inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition " +
                (rightPanelMode === "preview"
                  ? "bg-indigo-600 text-white"
                  : "text-slate-400 hover:text-slate-200")
              }
            >
              <Eye className="h-3 w-3" />
              Preview
            </button>
            <button
              type="button"
              aria-pressed={rightPanelMode === "visual"}
              onClick={() => handleRightPanelModeChange("visual")}
              className={
                "inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition " +
                (rightPanelMode === "visual"
                  ? "bg-indigo-600 text-white"
                  : "text-slate-400 hover:text-slate-200")
              }
            >
              <MousePointerClick className="h-3 w-3" />
              Visual
            </button>
            <button
              type="button"
              aria-pressed={rightPanelMode === "api"}
              onClick={() => handleRightPanelModeChange("api")}
              className={
                "inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition " +
                (rightPanelMode === "api"
                  ? "bg-indigo-600 text-white"
                  : "text-slate-400 hover:text-slate-200")
              }
            >
              <Server className="h-3 w-3" />
              API
            </button>
            <button
              type="button"
              aria-pressed={rightPanelMode === "database"}
              onClick={() => handleRightPanelModeChange("database")}
              className={
                "inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition " +
                (rightPanelMode === "database"
                  ? "bg-indigo-600 text-white"
                  : "text-slate-400 hover:text-slate-200")
              }
            >
              <Database className="h-3 w-3" />
              DB
            </button>
            <button
              type="button"
              aria-pressed={rightPanelMode === "env"}
              onClick={() => handleRightPanelModeChange("env")}
              className={
                "inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition " +
                (rightPanelMode === "env"
                  ? "bg-indigo-600 text-white"
                  : "text-slate-400 hover:text-slate-200")
              }
            >
              <Sliders className="h-3 w-3" />
              Env
            </button>
            <button
              type="button"
              aria-pressed={rightPanelMode === "build"}
              onClick={() => handleRightPanelModeChange("build")}
              className={
                "inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition " +
                (rightPanelMode === "build"
                  ? "bg-indigo-600 text-white"
                  : "text-slate-400 hover:text-slate-200")
              }
            >
              <Hammer className="h-3 w-3" />
              Build
            </button>
            <button
              type="button"
              aria-pressed={rightPanelMode === "deploy"}
              onClick={() => handleRightPanelModeChange("deploy")}
              className={
                "inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition " +
                (rightPanelMode === "deploy"
                  ? "bg-indigo-600 text-white"
                  : "text-slate-400 hover:text-slate-200")
              }
            >
              <Rocket className="h-3 w-3" />
              Deploy
            </button>
            <button
              type="button"
              aria-pressed={rightPanelMode === "git"}
              onClick={() => handleRightPanelModeChange("git")}
              className={
                "inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition " +
                (rightPanelMode === "git"
                  ? "bg-indigo-600 text-white"
                  : "text-slate-400 hover:text-slate-200")
              }
            >
              <GitBranch className="h-3 w-3" />
              Git
            </button>
            <button
              type="button"
              aria-pressed={rightPanelMode === "debug"}
              onClick={() => handleRightPanelModeChange("debug")}
              className={
                "inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition " +
                (rightPanelMode === "debug"
                  ? "bg-indigo-600 text-white"
                  : "text-slate-400 hover:text-slate-200")
              }
            >
              <Bug className="h-3 w-3" />
              Debug
            </button>
          </div>

          <button
            type="button"
            aria-pressed={consoleOpen}
            onClick={handleToggleConsole}
            className={
              "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition " +
              (consoleOpen
                ? "border-indigo-500/50 bg-indigo-500/15 text-indigo-200"
                : "border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800")
            }
          >
            <Terminal className="h-3.5 w-3.5" />
            Console
            {runtimeDiagnostics.filter((d) => d.severity === "error").length > 0 && (
              <span className="rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                {runtimeDiagnostics.filter((d) => d.severity === "error").length}
              </span>
            )}
          </button>

          <PluginWorkspaceExtensions runtime={pluginRuntime} />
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

      {(interruptedTasks.length > 0 || recoverableDrafts.length > 0) && (
        <div
          role="status"
          aria-live="polite"
          data-testid="resilience-recovery-banner"
          className="mx-4 mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-950/30 px-3 py-2 text-xs text-amber-200"
        >
          <span>
            {interruptedTasks.length > 0
              ? `Recovered from interrupted session: ${interruptedTasks.map((t) => t.label).join(", ")}. `
              : ""}
            {recoverableDrafts.length > 0
              ? `${recoverableDrafts.length} unsaved draft buffer(s) preserved.`
              : "Project files remain intact."}
          </span>
          <div className="flex items-center gap-2">
            {recoverableDrafts.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  const nextDrafts: Record<string, string> = { ...drafts };
                  for (const d of recoverableDrafts) {
                    nextDrafts[d.filePath] = d.content;
                    clearDraftBuffer(activeProject.id, d.filePath);
                  }
                  setDrafts(nextDrafts);
                  setRecoverableDrafts([]);
                }}
                className="rounded border border-amber-400/40 bg-amber-900/40 px-2 py-0.5 text-[11px] font-medium text-amber-100 hover:bg-amber-800/50"
              >
                Restore Drafts
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                for (const t of interruptedTasks) dismissInterruptedTask(t.taskId);
                for (const d of recoverableDrafts) {
                  clearDraftBuffer(activeProject.id, d.filePath);
                }
                setInterruptedTasks([]);
                setRecoverableDrafts([]);
              }}
              className="rounded border border-slate-700 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-800"
            >
              Dismiss
            </button>
          </div>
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
                if (created) {
                  openFileInTab(created.path);
                  void syncRunningRuntime(activeProject.id, [
                    { path: created.path, content: created.content },
                  ]);
                }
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
                if (renamed) {
                  void syncRunningRuntime(
                    activeProject.id,
                    [{ path: renamed.path, content: renamed.content }],
                    [oldPath]
                  );
                }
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

        {/* Right Pane: Live Preview / API Explorer / SQLite DB / Env & Deps / AI Builder */}
        {rightPanelMode === "debug" ? (
          <div className="flex w-full shrink-0 flex-col border-t border-slate-800 xl:w-[480px] xl:border-t-0 xl:border-l">
            <DebugVerificationPanel
              projectId={activeProject.id}
              projectName={activeProject.name}
              files={activeProject.files}
              runtimeDiagnostics={runtimeDiagnostics}
              settings={settings}
              gatewayReachable={gatewayHealth.online}
              gatewayClient={gatewayClient}
              verificationClient={verificationClient}
              onJumpToFile={(filePath, line) => handleJumpToMatch(filePath, line ?? 1)}
              onInspectDiff={(target) => {
                setActiveDiffTarget({
                  path: target.path,
                  action: target.action,
                  oldContent: target.oldContent,
                  newContent: target.newContent,
                  rationale: target.rationale,
                  source: "history",
                  sourceLabel: "AI Debug Fix",
                  recordId: `debug-${target.recordId}-${target.path}`,
                });
              }}
              onCommitProjectFiles={async (nextFiles, changedPaths) => {
                const prevPaths = new Set(activeProject.files.map((f) => f.path));
                const nextPathSet = new Set(nextFiles.map((f) => f.path));
                const deletedPaths = Array.from(prevPaths).filter(
                  (p) => !nextPathSet.has(p)
                );
                await replaceProjectFiles(
                  activeProject.id,
                  nextFiles.map((f) => ({ path: f.path, content: f.content }))
                );
                setDrafts((prev) => {
                  const next = { ...prev };
                  for (const p of changedPaths) delete next[p];
                  return next;
                });
                void syncRunningRuntime(
                  activeProject.id,
                  nextFiles.map((f) => ({ path: f.path, content: f.content })),
                  deletedPaths
                );
              }}
            />
          </div>
        ) : rightPanelMode === "git" ? (
          <div className="flex w-full shrink-0 flex-col border-t border-slate-800 xl:w-[460px] xl:border-t-0 xl:border-l">
            <GitPanel
              projectId={activeProject.id}
              savedFiles={savedRuntimeFiles}
              unsavedPaths={Array.from(dirtyPaths)}
              runtimeRunning={runtimeStatus?.state === "running"}
              gitClient={gitClient}
              onStatusUpdated={setGitHeaderStatus}
              onWorkingTreeSynced={async (nextFiles) => {
                const prevPaths = new Set(activeProject.files.map((f) => f.path));
                const nextPathSet = new Set(nextFiles.map((f) => f.path));
                const deletedPaths = Array.from(prevPaths).filter(
                  (p) => !nextPathSet.has(p)
                );
                await replaceProjectFiles(activeProject.id, nextFiles);
                // Clear stale editor drafts & tabs for files that no longer exist
                setDrafts({});
                setActiveDiffTarget(null);
                setOpenTabs((prev) => {
                  const kept = prev.filter((p) => nextPathSet.has(p));
                  return kept.length > 0 ? kept : nextFiles[0] ? [nextFiles[0].path] : [];
                });
                if (activeFilePath && !nextPathSet.has(activeFilePath)) {
                  setActiveFilePath(nextFiles[0]?.path ?? null);
                }
                void syncRunningRuntime(activeProject.id, nextFiles, deletedPaths);
              }}
              onInspectDiff={(diff) => {
                setActiveDiffTarget({
                  path: diff.path,
                  action:
                    diff.oldContent === null
                      ? "create"
                      : diff.newContent === null
                        ? "delete"
                        : "update",
                  oldContent: diff.oldContent,
                  newContent: diff.newContent,
                  rationale: diff.staged ? "Staged Git diff" : "Unstaged Git diff",
                  source: "history",
                  sourceLabel: diff.staged ? "Git Staged" : "Git Working Tree",
                  recordId: `git-${diff.staged ? "staged" : "work"}-${diff.path}`,
                });
              }}
            />
          </div>
        ) : rightPanelMode === "build" || rightPanelMode === "deploy" ? (
          <div className="flex w-full shrink-0 flex-col border-t border-slate-800 xl:w-[460px] xl:border-t-0 xl:border-l">
            <BuildDeployPanel
              mode={rightPanelMode}
              projectId={activeProject.id}
              projectName={activeProject.name}
              files={runtimeFiles}
              compatibility={runtimeCompatibility}
              gatewayReachable={gatewayHealth.online}
              onRequestAiPrompt={(prompt) => {
                setRepairPrompt({
                  id: Date.now(),
                  prompt,
                });
                handleRightPanelModeChange("ai");
              }}
            />
          </div>
        ) : rightPanelMode === "visual" ? (
          <div className="flex w-full shrink-0 flex-col border-t border-slate-800 xl:w-[760px] xl:border-t-0 xl:border-l">
            <VisualEditorPanel
              projectId={activeProject.id}
              files={runtimeFiles}
              status={runtimeStatus}
              compatibility={runtimeCompatibility}
              gatewayReachable={gatewayHealth.online}
              viewport={viewport}
              isBusy={isRuntimeBusy}
              errorDiagnostics={runtimeDiagnostics.filter(
                (d) => d.severity === "error"
              )}
              onViewportChange={handleViewportChange}
              onStart={(mode) => void handleStartRuntime(mode)}
              onStop={() => void handleStopRuntime()}
              onRestart={() => void handleRestartRuntime()}
              onRestartService={(svc) => void handleRestartService(svc)}
              onBrowserDiagnostic={handleBrowserDiagnostic}
              onFixWithAI={handleFixWithAI}
              onApplyFileChange={async (filePath, nextContent) => {
                await updateFile(activeProject.id, filePath, nextContent);
                setDrafts((prev) => {
                  if (prev[filePath] === undefined) return prev;
                  const next = { ...prev };
                  delete next[filePath];
                  return next;
                });
                await syncRunningRuntime(
                  activeProject.id,
                  [{ path: filePath, content: nextContent }],
                  []
                );
              }}
              onJumpToSource={(filePath, line) => handleJumpToMatch(filePath, line)}
              onOpenDiffViewer={(plan) => {
                setActiveDiffTarget({
                  path: plan.filePath,
                  action: "update",
                  oldContent: plan.originalContent,
                  newContent: plan.updatedContent,
                  rationale: plan.summary,
                  source: "history",
                  sourceLabel: "Visual Editor",
                  recordId: `visual-${plan.updatedHash}`,
                });
              }}
            />
          </div>
        ) : rightPanelMode === "preview" ? (
          <div className="flex w-full shrink-0 flex-col border-t border-slate-800 xl:w-[560px] xl:border-t-0 xl:border-l">
            <LivePreviewPanel
              projectId={activeProject.id}
              status={runtimeStatus}
              compatibility={runtimeCompatibility}
              gatewayReachable={gatewayHealth.online}
              viewport={viewport}
              isBusy={isRuntimeBusy}
              errorDiagnostics={runtimeDiagnostics.filter(
                (d) => d.severity === "error"
              )}
              onViewportChange={handleViewportChange}
              onStart={(mode) => void handleStartRuntime(mode)}
              onStop={() => void handleStopRuntime()}
              onRestart={() => void handleRestartRuntime()}
              onRestartService={(svc) => void handleRestartService(svc)}
              onBrowserDiagnostic={handleBrowserDiagnostic}
              onFixWithAI={handleFixWithAI}
              onOpenVisualEditor={() => handleRightPanelModeChange("visual")}
            />
          </div>
        ) : rightPanelMode === "api" ? (
          <div className="flex w-full shrink-0 flex-col border-t border-slate-800 xl:w-[460px] xl:border-t-0 xl:border-l">
            <ApiExplorerPanel
              projectId={activeProject.id}
              projectName={activeProject.name}
              files={savedRuntimeFiles}
              status={runtimeStatus}
              gatewayReachable={gatewayHealth.online}
              runtimeClient={runtimeClient}
              onJumpToFile={openFileInTab}
              onRequestAiApiGeneration={(prompt) => {
                setRepairPrompt({ id: Date.now(), prompt });
                setRightPanelMode("ai");
              }}
            />
          </div>
        ) : rightPanelMode === "database" ? (
          <div className="flex w-full shrink-0 flex-col border-t border-slate-800 xl:w-[460px] xl:border-t-0 xl:border-l">
            <DatabaseSchemaPanel
              projectId={activeProject.id}
              files={savedRuntimeFiles}
              gatewayReachable={gatewayHealth.online}
              runtimeClient={runtimeClient}
              onJumpToFile={openFileInTab}
              onRequestAiSchemaChange={(prompt) => {
                setRepairPrompt({ id: Date.now(), prompt });
                setRightPanelMode("ai");
              }}
            />
          </div>
        ) : rightPanelMode === "env" ? (
          <div className="flex w-full shrink-0 flex-col border-t border-slate-800 xl:w-[460px] xl:border-t-0 xl:border-l">
            <EnvAndDepsPanel
              projectId={activeProject.id}
              files={savedRuntimeFiles}
              envVars={projectEnvVars}
              gatewayReachable={gatewayHealth.online}
              runtimeClient={runtimeClient}
              onEnvVarsChange={setProjectEnvVars}
            />
          </div>
        ) : (
          <GenerationPanel
            projectId={activeProject.id}
            activeFilePath={activeFilePath}
            pendingRecord={pendingGeneration}
            onPendingRecordChange={handlePendingRecordChange}
            onSelectFile={openFileInTab}
            onInspectDiff={(target) => setActiveDiffTarget(target)}
            onGenerationApplied={syncAfterGenerationChange}
            onGenerationRolledBack={syncAfterGenerationChange}
            externalRepairPrompt={repairPrompt}
            onClearRepairPrompt={() => setRepairPrompt(null)}
          />
        )}
      </div>

      {consoleOpen && (
        <DiagnosticsConsolePanel
          status={runtimeStatus}
          diagnostics={runtimeDiagnostics}
          logs={runtimeLogs}
          onClear={() => {
            setRuntimeDiagnostics([]);
            setRuntimeLogs([]);
            if (gatewayHealth.online) {
              void runtimeClient.clearDiagnostics(activeProject.id).catch(() => {});
            }
          }}
          onJumpToLocation={(filePath, line) => handleJumpToMatch(filePath, line)}
          onFixWithAI={handleFixWithAI}
        />
      )}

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
          void syncRunningRuntime(activeProject.id, [], [pathToRemove]);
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
          void syncRunningRuntime(activeProject.id, [], deletedPaths);
          setDeleteFolderTarget(null);
        }}
      />
    </main>
  );
}
