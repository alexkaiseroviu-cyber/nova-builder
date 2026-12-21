import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  FileDiff,
  GitBranch,
  GitCommit,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
} from "lucide-react";
import type {
  GitAuthStatus,
  GitBranch as GitBranchInfo,
  GitCommitSummary,
  GitConflictFile,
  GitDiffResult,
  GitFileChange,
  GitFileSnapshot,
  GitRemote,
  GitStatus,
} from "../../core/git/contracts";
import type { GitClient } from "../../core/git/gitClient";
import { GitConflictResolver } from "./GitConflictResolver";
import { GitHistoryPanel } from "./GitHistoryPanel";
import { GitRemoteSection } from "./GitRemoteSection";

export interface GitPanelProps {
  projectId: string;
  savedFiles: GitFileSnapshot[];
  unsavedPaths: string[];
  runtimeRunning: boolean;
  gitClient: GitClient;
  onWorkingTreeSynced: (files: GitFileSnapshot[], reason: string) => Promise<void>;
  onInspectDiff: (diff: GitDiffResult) => void;
  onStatusUpdated?: (status: GitStatus) => void;
}

type GitSubTab = "changes" | "history" | "remotes" | "conflicts";

function statusBadgeStyle(code: string): string {
  if (code === "A" || code === "?") {
    return "bg-emerald-500/15 text-emerald-300 border-emerald-500/30";
  }
  if (code === "D") {
    return "bg-rose-500/15 text-rose-300 border-rose-500/30";
  }
  if (code === "U") {
    return "bg-amber-500/20 text-amber-200 border-amber-500/40";
  }
  return "bg-sky-500/15 text-sky-300 border-sky-500/30";
}

export function GitPanel({
  projectId,
  savedFiles,
  unsavedPaths,
  runtimeRunning,
  gitClient,
  onWorkingTreeSynced,
  onInspectDiff,
  onStatusUpdated,
}: GitPanelProps) {
  const [subTab, setSubTab] = useState<GitSubTab>("changes");
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [branches, setBranches] = useState<GitBranchInfo[]>([]);
  const [commits, setCommits] = useState<GitCommitSummary[]>([]);
  const [historyHasMore, setHistoryHasMore] = useState(false);
  const [remotes, setRemotes] = useState<GitRemote[]>([]);
  const [conflicts, setConflicts] = useState<GitConflictFile[]>([]);
  const [authStatus, setAuthStatus] = useState<GitAuthStatus | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [commitMessage, setCommitMessage] = useState("");
  const [newBranchName, setNewBranchName] = useState("");
  const [showBranchManager, setShowBranchManager] = useState(false);
  const [renameTarget, setRenameTarget] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [pendingDiscardPath, setPendingDiscardPath] = useState<string | null>(null);
  const [pendingSwitchBranch, setPendingSwitchBranch] = useState<string | null>(null);

  const refreshAll = useCallback(
    async (syncFiles = true) => {
      setBusy(true);
      setError(null);
      try {
        const nextStatus = await gitClient.getStatus(
          projectId,
          syncFiles ? savedFiles : undefined
        );
        setStatus(nextStatus);
        onStatusUpdated?.(nextStatus);

        if (nextStatus.initialized) {
          const [branchList, historyPage, remoteList, auth, conflictList] =
            await Promise.all([
              gitClient.listBranches(projectId),
              gitClient.getCommitHistory(projectId, { limit: 25, skip: 0 }),
              gitClient.listRemotes(projectId),
              gitClient.getAuthStatus().catch(() => null),
              nextStatus.conflicted.length > 0 || nextStatus.mergeInProgress
                ? gitClient.getConflicts(projectId)
                : Promise.resolve([]),
            ]);
          setBranches(branchList);
          setCommits(historyPage.commits);
          setHistoryHasMore(historyPage.hasMore);
          setRemotes(remoteList);
          setAuthStatus(auth);
          setConflicts(conflictList);
        } else {
          setBranches([]);
          setCommits([]);
          setHistoryHasMore(false);
          setRemotes([]);
          setConflicts([]);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load Git status.");
      } finally {
        setBusy(false);
      }
    },
    [gitClient, onStatusUpdated, projectId, savedFiles]
  );

  useEffect(() => {
    void refreshAll(true);
  }, [refreshAll]);

  const runAction = async (
    action: () => Promise<{
      status?: GitStatus;
      files?: GitFileSnapshot[];
      message?: string;
      summary?: string;
    }>,
    syncReason?: string
  ) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await action();
      if (result.files && syncReason) {
        await onWorkingTreeSynced(result.files, syncReason);
      }
      if (result.status) {
        setStatus(result.status);
        onStatusUpdated?.(result.status);
      }
      setNotice(result.message ?? result.summary ?? null);
      await refreshAll(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Git operation failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleInspectFile = async (change: GitFileChange, staged: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const diff = await gitClient.getDiff(projectId, change.path, {
        staged,
        files: savedFiles,
      });
      onInspectDiff(diff);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to compute diff.");
    } finally {
      setBusy(false);
    }
  };

  const handleSwitchBranchRequest = async (branchName: string, force = false) => {
    const hasDirty =
      (status?.staged.length ?? 0) > 0 ||
      (status?.unstaged.length ?? 0) > 0 ||
      unsavedPaths.length > 0;
    if (!force && hasDirty) {
      setPendingSwitchBranch(branchName);
      return;
    }
    setPendingSwitchBranch(null);
    await runAction(
      () =>
        gitClient.switchBranch(projectId, branchName, {
          force,
          files: savedFiles,
        }),
      `Switched to branch "${branchName}"`
    );
  };

  const changeCount = useMemo(() => {
    if (!status) return 0;
    return (
      status.staged.length +
      status.unstaged.length +
      status.untracked.length +
      status.conflicted.length
    );
  }, [status]);

  if (!status) {
    return (
      <div className="p-4 text-xs text-slate-400" data-testid="git-panel">
        Loading Git repository status...
      </div>
    );
  }

  if (!status.initialized) {
    return (
      <div className="space-y-4 p-4" data-testid="git-panel">
        <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-4 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <GitBranch className="h-4 w-4 text-indigo-400" />
            Initialize Git Repository
          </div>
          <p className="text-xs leading-relaxed text-slate-400">
            This project is not yet tracked by Git. Initializing creates a real
            local Git repository on branch <span className="font-mono text-slate-200">main</span>{" "}
            and generates a runtime-appropriate <span className="font-mono text-slate-200">.gitignore</span>.
          </p>
          {error && (
            <div className="rounded border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-200">
              {error}
            </div>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void runAction(
                () => gitClient.initRepository(projectId, savedFiles),
                "Initialized Git repository"
              )
            }
            className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            <GitBranch className="h-3.5 w-3.5" />
            Initialize Git Repository
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col overflow-hidden" data-testid="git-panel">
      {/* Header: branch selector + refresh */}
      <div className="border-b border-slate-800 bg-slate-900/70 px-3 py-2 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <GitBranch className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
            <select
              aria-label="Current Git branch"
              value={status.branch}
              disabled={busy}
              onChange={(e) => {
                if (e.target.value !== status.branch) {
                  void handleSwitchBranchRequest(e.target.value);
                }
              }}
              className="max-w-[160px] truncate rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs font-medium text-slate-100 focus:border-indigo-500 focus:outline-none"
            >
              {branches.length === 0 ? (
                <option value={status.branch}>{status.branch}</option>
              ) : (
                branches.map((b) => (
                  <option key={b.name} value={b.name}>
                    {b.name}
                  </option>
                ))
              )}
            </select>
            <button
              type="button"
              onClick={() => setShowBranchManager((v) => !v)}
              className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
            >
              Branches
            </button>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => void refreshAll(true)}
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white disabled:opacity-50"
            title="Refresh Git status"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
          </button>
        </div>

        {/* Sub-tabs */}
        <div className="flex gap-1">
          {(
            [
              ["changes", `Changes (${changeCount})`],
              ["history", `History (${commits.length})`],
              ["remotes", `Remotes (${remotes.length})`],
              [
                "conflicts",
                `Conflicts (${status.conflicted.length})`,
              ],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSubTab(id)}
              className={`rounded px-2 py-1 text-[11px] font-medium transition ${
                subTab === id
                  ? "bg-indigo-600/25 text-indigo-200 border border-indigo-500/40"
                  : id === "conflicts" && status.conflicted.length > 0
                    ? "bg-amber-500/20 text-amber-200 border border-amber-500/40"
                    : "text-slate-400 hover:bg-slate-800 hover:text-slate-200"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Feedback banners */}
      <div className="space-y-1.5 px-3 pt-2">
        {error && (
          <div className="rounded border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-200">
            {error}
          </div>
        )}
        {notice && (
          <div className="rounded border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1.5 text-xs text-emerald-200">
            {notice}
          </div>
        )}

        {/* Branch switch dirty-tree / unsaved warning confirmation */}
        {pendingSwitchBranch && (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 space-y-2 text-xs text-amber-100">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              <div>
                <div className="font-semibold">
                  Confirm Branch Switch to "{pendingSwitchBranch}"
                </div>
                <p className="mt-0.5 text-[11px] text-amber-200/90">
                  {unsavedPaths.length > 0
                    ? `You have ${unsavedPaths.length} unsaved editor buffer(s) and/or uncommitted changes. `
                    : "You have uncommitted working tree changes. "}
                  {runtimeRunning
                    ? "The active runtime preview will reload after switching. "
                    : ""}
                  Force switching will discard uncommitted tracked changes.
                </p>
              </div>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void handleSwitchBranchRequest(pendingSwitchBranch, true)
                }
                className="rounded bg-amber-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-amber-500"
              >
                Force Switch Branch
              </button>
              <button
                type="button"
                onClick={() => setPendingSwitchBranch(null)}
                className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* Branch management drawer */}
        {showBranchManager && (
          <div className="rounded-lg border border-slate-800 bg-slate-900/80 p-2.5 space-y-2">
            <div className="flex gap-1.5">
              <input
                type="text"
                value={newBranchName}
                onChange={(e) => setNewBranchName(e.target.value)}
                placeholder="New branch name (e.g. feat/login)"
                className="flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
              />
              <button
                type="button"
                disabled={busy || !newBranchName.trim()}
                onClick={async () => {
                  const target = newBranchName.trim();
                  setNewBranchName("");
                  await runAction(
                    () =>
                      gitClient.createBranch(projectId, target, {
                        checkout: true,
                      }),
                    `Created and switched to branch "${target}"`
                  );
                }}
                className="inline-flex items-center gap-1 rounded bg-indigo-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                <Plus className="h-3 w-3" />
                Create
              </button>
            </div>
            <div className="space-y-1 max-h-36 overflow-auto">
              {branches.map((b) => (
                <div
                  key={b.name}
                  className="flex items-center justify-between gap-2 rounded bg-slate-950/70 px-2 py-1 text-xs"
                >
                  {renameTarget === b.name ? (
                    <div className="flex flex-1 items-center gap-1">
                      <input
                        type="text"
                        value={renameValue}
                        onChange={(e) => setRenameValue(e.target.value)}
                        className="flex-1 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-xs text-white"
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          const next = renameValue.trim();
                          setRenameTarget(null);
                          if (next && next !== b.name) {
                            await runAction(() =>
                              gitClient.renameBranch(projectId, b.name, next)
                            );
                          }
                        }}
                        className="rounded bg-emerald-600 px-1.5 py-0.5 text-[10px] text-white"
                      >
                        Save
                      </button>
                    </div>
                  ) : (
                    <>
                      <span className="truncate font-mono text-slate-200">
                        {b.current ? "* " : ""}
                        {b.name}
                      </span>
                      <div className="flex items-center gap-1">
                        {!b.current && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleSwitchBranchRequest(b.name)}
                            className="rounded border border-slate-700 px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-slate-800"
                          >
                            Switch
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setRenameTarget(b.name);
                            setRenameValue(b.name);
                          }}
                          className="rounded border border-slate-700 px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-slate-800"
                        >
                          Rename
                        </button>
                        {!b.current && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void runAction(() =>
                                gitClient.deleteBranch(projectId, b.name)
                              )
                            }
                            className="rounded p-0.5 text-slate-400 hover:text-rose-400"
                            title="Delete branch"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    </>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Scrollable body */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {subTab === "changes" && (
          <>
            {/* Unsaved editor buffer warning */}
            {unsavedPaths.length > 0 && (
              <div
                className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-200"
                data-testid="git-unsaved-warning"
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                <div>
                  <span className="font-semibold">
                    {unsavedPaths.length} unsaved editor buffer(s):
                  </span>{" "}
                  {unsavedPaths.slice(0, 3).join(", ")}
                  {unsavedPaths.length > 3 ? "…" : ""}. Save your files first — Git
                  only stages and commits saved files on disk.
                </div>
              </div>
            )}

            {/* Commit box */}
            <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-2.5 space-y-2">
              <textarea
                aria-label="Commit message"
                rows={2}
                value={commitMessage}
                onChange={(e) => setCommitMessage(e.target.value)}
                placeholder="Commit message (required)..."
                className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
              />
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] text-slate-400">
                  {status.staged.length} staged file(s)
                </span>
                <button
                  type="button"
                  disabled={
                    busy ||
                    !commitMessage.trim() ||
                    status.staged.length === 0 ||
                    status.conflicted.length > 0
                  }
                  onClick={async () => {
                    const msg = commitMessage.trim();
                    await runAction(() =>
                      gitClient.createCommit(projectId, msg, {
                        files: savedFiles,
                      })
                    );
                    setCommitMessage("");
                  }}
                  className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <GitCommit className="h-3.5 w-3.5" />
                  Commit Staged
                </button>
              </div>
              {status.lastCommit && (
                <div className="border-t border-slate-800 pt-1.5 text-[10px] text-slate-400">
                  Last commit:{" "}
                  <span className="font-mono text-indigo-300">
                    {status.lastCommit.shortSha}
                  </span>{" "}
                  — {status.lastCommit.subject}
                </div>
              )}
            </div>

            {/* Staged changes */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                  Staged Changes ({status.staged.length})
                </span>
                {status.staged.length > 0 && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runAction(() =>
                        gitClient.unstageAll(projectId, savedFiles)
                      )
                    }
                    className="text-[10px] text-slate-400 hover:text-white"
                  >
                    Unstage All
                  </button>
                )}
              </div>
              {status.staged.length === 0 ? (
                <div className="text-[11px] text-slate-500">No staged files.</div>
              ) : (
                status.staged.map((item) => (
                  <div
                    key={`staged-${item.path}`}
                    className="flex items-center justify-between gap-2 rounded border border-slate-800/80 bg-slate-900/50 px-2 py-1 text-xs"
                  >
                    <button
                      type="button"
                      onClick={() => void handleInspectFile(item, true)}
                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left hover:text-indigo-300"
                    >
                      <span
                        className={`rounded border px-1 font-mono text-[10px] ${statusBadgeStyle(
                          item.code
                        )}`}
                      >
                        {item.code}
                      </span>
                      <span className="truncate font-mono text-[11px] text-slate-200">
                        {item.path}
                      </span>
                    </button>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleInspectFile(item, true)}
                        className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                        title="View diff"
                      >
                        <FileDiff className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void runAction(() =>
                            gitClient.unstageFiles(
                              projectId,
                              [item.path],
                              savedFiles
                            )
                          )
                        }
                        className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                        title="Unstage file"
                      >
                        <Minus className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Unstaged + Untracked changes */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                  Changes ({status.unstaged.length + status.untracked.length})
                </span>
                {status.unstaged.length + status.untracked.length > 0 && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runAction(() =>
                        gitClient.stageAll(projectId, savedFiles)
                      )
                    }
                    className="text-[10px] text-indigo-300 hover:text-indigo-200"
                  >
                    Stage All
                  </button>
                )}
              </div>
              {status.unstaged.length + status.untracked.length === 0 ? (
                <div className="text-[11px] text-slate-500">
                  Working tree is clean.
                </div>
              ) : (
                [...status.unstaged, ...status.untracked].map((item) => (
                  <div
                    key={`work-${item.path}`}
                    className="space-y-1 rounded border border-slate-800/80 bg-slate-900/50 px-2 py-1 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => void handleInspectFile(item, false)}
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left hover:text-indigo-300"
                      >
                        <span
                          className={`rounded border px-1 font-mono text-[10px] ${statusBadgeStyle(
                            item.code
                          )}`}
                        >
                          {item.code === "?" ? "U" : item.code}
                        </span>
                        <span className="truncate font-mono text-[11px] text-slate-200">
                          {item.path}
                        </span>
                      </button>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleInspectFile(item, false)}
                          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                          title="View diff"
                        >
                          <FileDiff className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void runAction(() =>
                              gitClient.stageFiles(
                                projectId,
                                [item.path],
                                savedFiles
                              )
                            )
                          }
                          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-emerald-300"
                          title="Stage file"
                        >
                          <Plus className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setPendingDiscardPath(item.path)}
                          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-rose-400"
                          title="Discard changes"
                        >
                          <RotateCcw className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                    {pendingDiscardPath === item.path && (
                      <div className="flex items-center justify-between gap-2 rounded bg-rose-500/10 px-2 py-1 text-[10px] text-rose-200">
                        <span>Discard changes to {item.path}?</span>
                        <div className="flex gap-1">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={async () => {
                              const p = item.path;
                              setPendingDiscardPath(null);
                              await runAction(
                                () =>
                                  gitClient.discardChanges(
                                    projectId,
                                    [p],
                                    true,
                                    savedFiles
                                  ),
                                `Discarded changes in ${p}`
                              );
                            }}
                            className="inline-flex items-center gap-0.5 rounded bg-rose-600 px-1.5 py-0.5 font-medium text-white"
                          >
                            <Check className="h-2.5 w-2.5" />
                            Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => setPendingDiscardPath(null)}
                            className="rounded border border-slate-700 px-1.5 py-0.5 text-slate-300"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </>
        )}

        {subTab === "history" && (
          <GitHistoryPanel
            commits={commits}
            hasMore={historyHasMore}
            busy={busy}
            onLoadMore={async () => {
              setBusy(true);
              try {
                const page = await gitClient.getCommitHistory(projectId, {
                  limit: 25,
                  skip: commits.length,
                });
                setCommits((prev) => [...prev, ...page.commits]);
                setHistoryHasMore(page.hasMore);
              } finally {
                setBusy(false);
              }
            }}
            onInspectCommit={(sha) => gitClient.getCommitDetail(projectId, sha)}
            onCompareCommits={(baseSha, headSha) =>
              gitClient.compareCommits(projectId, baseSha, headSha)
            }
            onRestoreFile={async (sha, filePath) => {
              await runAction(
                () => gitClient.restoreFileFromCommit(projectId, sha, filePath),
                `Restored ${filePath} from ${sha.slice(0, 7)}`
              );
            }}
            onRevertCommit={async (sha) => {
              await runAction(
                () => gitClient.revertCommit(projectId, sha),
                `Reverted commit ${sha.slice(0, 7)}`
              );
            }}
            onCreateBranchFromCommit={async (sha, branchName) => {
              await runAction(
                () =>
                  gitClient.createBranchFromCommit(
                    projectId,
                    sha,
                    branchName,
                    true
                  ),
                `Created branch "${branchName}" from ${sha.slice(0, 7)}`
              );
            }}
          />
        )}

        {subTab === "remotes" && (
          <GitRemoteSection
            remotes={remotes}
            status={status}
            authStatus={authStatus}
            busy={busy}
            onAddRemote={async (name, url) => {
              await runAction(() => gitClient.addRemote(projectId, name, url));
            }}
            onRemoveRemote={async (name) => {
              await runAction(() => gitClient.removeRemote(projectId, name));
            }}
            onFetch={async (remote) => {
              await runAction(() => gitClient.fetchRemote(projectId, remote));
            }}
            onPull={async (remote) => {
              await runAction(
                () => gitClient.pullRemote(projectId, remote),
                `Pulled latest changes from ${remote}`
              );
            }}
            onPush={async (remote) => {
              await runAction(() => gitClient.pushRemote(projectId, remote));
            }}
          />
        )}

        {subTab === "conflicts" && (
          <GitConflictResolver
            conflicts={conflicts}
            mergeInProgress={status.mergeInProgress}
            busy={busy}
            onResolveFile={async (filePath, content) => {
              await runAction(
                () => gitClient.resolveConflict(projectId, filePath, content),
                `Resolved conflict in ${filePath}`
              );
            }}
            onAbortMerge={async () => {
              await runAction(
                () => gitClient.abortMerge(projectId),
                "Aborted merge"
              );
            }}
            onCompleteMerge={async (message) => {
              await runAction(
                () => gitClient.completeMerge(projectId, message, true),
                "Completed merge commit"
              );
            }}
          />
        )}
      </div>
    </div>
  );
}
