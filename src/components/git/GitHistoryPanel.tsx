import { useState } from "react";
import {
  GitBranch,
  GitCommit,
  GitCompare,
  RotateCcw,
  Undo2,
} from "lucide-react";
import type {
  GitCommitCompareResult,
  GitCommitDetail,
  GitCommitSummary,
} from "../../core/git/contracts";

interface GitHistoryPanelProps {
  commits: GitCommitSummary[];
  hasMore: boolean;
  busy: boolean;
  onLoadMore: () => Promise<void>;
  onInspectCommit: (sha: string) => Promise<GitCommitDetail>;
  onCompareCommits: (
    baseSha: string,
    headSha: string
  ) => Promise<GitCommitCompareResult>;
  onRestoreFile: (sha: string, path: string) => Promise<void>;
  onRevertCommit: (sha: string) => Promise<void>;
  onCreateBranchFromCommit: (sha: string, branchName: string) => Promise<void>;
}

export function GitHistoryPanel({
  commits,
  hasMore,
  busy,
  onLoadMore,
  onInspectCommit,
  onCompareCommits,
  onRestoreFile,
  onRevertCommit,
  onCreateBranchFromCommit,
}: GitHistoryPanelProps) {
  const [selectedDetail, setSelectedDetail] = useState<GitCommitDetail | null>(
    null
  );
  const [compareBase, setCompareBase] = useState<string>("");
  const [compareHead, setCompareHead] = useState<string>("");
  const [compareResult, setCompareResult] =
    useState<GitCommitCompareResult | null>(null);
  const [branchInput, setBranchInput] = useState("");
  const [loadingDetail, setLoadingDetail] = useState(false);

  const handleSelect = async (sha: string) => {
    setLoadingDetail(true);
    try {
      const detail = await onInspectCommit(sha);
      setSelectedDetail(detail);
    } finally {
      setLoadingDetail(false);
    }
  };

  const handleCompare = async () => {
    if (!compareBase || !compareHead || compareBase === compareHead) return;
    setLoadingDetail(true);
    try {
      const res = await onCompareCommits(compareBase, compareHead);
      setCompareResult(res);
    } finally {
      setLoadingDetail(false);
    }
  };

  if (commits.length === 0) {
    return (
      <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-4 text-center text-xs text-slate-400">
        No commits yet. Stage files and create your first commit.
      </div>
    );
  }

  return (
    <div className="space-y-3" data-testid="git-history-panel">
      {/* Commit compare bar */}
      {commits.length >= 2 && (
        <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-2.5 space-y-2">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-300">
            <GitCompare className="h-3.5 w-3.5 text-indigo-400" />
            Compare Commits
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <select
              aria-label="Base commit"
              value={compareBase}
              onChange={(e) => setCompareBase(e.target.value)}
              className="flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-200"
            >
              <option value="">Base commit...</option>
              {commits.map((c) => (
                <option key={c.sha} value={c.sha}>
                  {c.shortSha} — {c.subject.slice(0, 32)}
                </option>
              ))}
            </select>
            <select
              aria-label="Head commit"
              value={compareHead}
              onChange={(e) => setCompareHead(e.target.value)}
              className="flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-200"
            >
              <option value="">Head commit...</option>
              {commits.map((c) => (
                <option key={c.sha} value={c.sha}>
                  {c.shortSha} — {c.subject.slice(0, 32)}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={
                busy ||
                loadingDetail ||
                !compareBase ||
                !compareHead ||
                compareBase === compareHead
              }
              onClick={() => void handleCompare()}
              className="rounded bg-indigo-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              Compare
            </button>
          </div>
          {compareResult && (
            <div className="rounded border border-slate-800 bg-slate-950 p-2 space-y-1">
              <div className="text-[11px] text-slate-300">
                {compareResult.files.length} file(s) changed between{" "}
                <span className="font-mono text-indigo-300">
                  {compareResult.baseSha.slice(0, 7)}
                </span>{" "}
                and{" "}
                <span className="font-mono text-indigo-300">
                  {compareResult.headSha.slice(0, 7)}
                </span>
              </div>
              <pre className="max-h-36 overflow-auto whitespace-pre-wrap font-mono text-[10px] text-slate-300">
                {compareResult.patch || "(no textual diff)"}
              </pre>
            </div>
          )}
        </div>
      )}

      {/* Commit list */}
      <div className="divide-y divide-slate-800/80 rounded-lg border border-slate-800 bg-slate-900/50">
        {commits.map((commit) => (
          <button
            key={commit.sha}
            type="button"
            onClick={() => void handleSelect(commit.sha)}
            className={`flex w-full items-start justify-between gap-2 px-3 py-2 text-left transition hover:bg-slate-800/60 ${
              selectedDetail?.sha === commit.sha ? "bg-indigo-500/10" : ""
            }`}
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <GitCommit className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                <span className="truncate text-xs font-medium text-slate-100">
                  {commit.subject}
                </span>
              </div>
              <div className="mt-0.5 text-[10px] text-slate-400">
                {commit.authorName} •{" "}
                {new Date(commit.committedAt).toLocaleString()}
              </div>
            </div>
            <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-indigo-300">
              {commit.shortSha}
            </span>
          </button>
        ))}
      </div>

      {hasMore && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void onLoadMore()}
          className="w-full rounded-md border border-slate-800 bg-slate-900 py-1.5 text-xs text-slate-300 hover:bg-slate-800 disabled:opacity-50"
        >
          Load Older Commits
        </button>
      )}

      {/* Selected commit details & recovery actions */}
      {selectedDetail && (
        <div className="rounded-lg border border-slate-800 bg-slate-950/90 p-3 space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="text-xs font-semibold text-white">
                {selectedDetail.subject}
              </div>
              <div className="font-mono text-[10px] text-slate-400">
                {selectedDetail.sha}
              </div>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void onRevertCommit(selectedDetail.sha)}
              className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[10px] font-medium text-amber-200 hover:bg-amber-500/20 disabled:opacity-50"
            >
              <Undo2 className="h-3 w-3" />
              Safe Revert
            </button>
          </div>

          {/* Branch from commit */}
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={branchInput}
              onChange={(e) => setBranchInput(e.target.value)}
              placeholder="New branch from this commit..."
              className="flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-100 focus:border-indigo-500 focus:outline-none"
            />
            <button
              type="button"
              disabled={busy || !branchInput.trim()}
              onClick={async () => {
                await onCreateBranchFromCommit(
                  selectedDetail.sha,
                  branchInput.trim()
                );
                setBranchInput("");
              }}
              className="inline-flex items-center gap-1 rounded bg-slate-800 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-700 disabled:opacity-50"
            >
              <GitBranch className="h-3 w-3" />
              Branch
            </button>
          </div>

          {/* Changed files with per-file restore */}
          <div className="space-y-1">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
              Changed Files ({selectedDetail.files.length})
            </div>
            {selectedDetail.files.map((file) => (
              <div
                key={file.path}
                className="flex items-center justify-between gap-2 rounded bg-slate-900/80 px-2 py-1 text-[11px]"
              >
                <span className="truncate font-mono text-slate-200">
                  <span className="mr-1.5 text-indigo-400">{file.status}</span>
                  {file.path}
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-[10px] text-emerald-400">
                    +{file.additions}
                  </span>
                  <span className="text-[10px] text-rose-400">
                    -{file.deletions}
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void onRestoreFile(selectedDetail.sha, file.path)
                    }
                    className="inline-flex items-center gap-1 rounded border border-slate-700 px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-slate-800"
                    title="Restore this file from commit"
                  >
                    <RotateCcw className="h-2.5 w-2.5" />
                    Restore
                  </button>
                </div>
              </div>
            ))}
          </div>

          {selectedDetail.patch && (
            <pre className="max-h-44 overflow-auto rounded border border-slate-800 bg-slate-900/70 p-2 font-mono text-[10px] text-slate-300">
              {selectedDetail.patch}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
