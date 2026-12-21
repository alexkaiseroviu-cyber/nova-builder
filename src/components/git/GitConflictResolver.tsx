import { useState } from "react";
import { AlertTriangle, Check, GitMerge, RotateCcw } from "lucide-react";
import type { GitConflictFile } from "../../core/git/contracts";

interface GitConflictResolverProps {
  conflicts: GitConflictFile[];
  mergeInProgress: boolean;
  busy: boolean;
  onResolveFile: (path: string, content: string) => Promise<void>;
  onAbortMerge: () => Promise<void>;
  onCompleteMerge: (message: string) => Promise<void>;
}

function hasMarkersInText(text: string): boolean {
  return /^(?:<{7}(?:s|$)|={7}$|>{7}(?:s|$))/m.test(text);
}

export function GitConflictResolver({
  conflicts,
  mergeInProgress,
  busy,
  onResolveFile,
  onAbortMerge,
  onCompleteMerge,
}: GitConflictResolverProps) {
  const [selectedPath, setSelectedPath] = useState<string>(
    conflicts[0]?.path ?? ""
  );
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [mergeMessage, setMergeMessage] = useState("Merge remote changes");
  const [confirmMerge, setConfirmMerge] = useState(false);

  const active =
    conflicts.find((c) => c.path === selectedPath) ?? conflicts[0] ?? null;
  const activeDraft = active
    ? (drafts[active.path] ?? active.workingContent)
    : "";
  const activeHasMarkers = hasMarkersInText(activeDraft);

  if (!mergeInProgress && conflicts.length === 0) {
    return (
      <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-4 text-center text-xs text-slate-400">
        No merge conflicts detected.
      </div>
    );
  }

  return (
    <div className="space-y-3" data-testid="git-conflict-resolver">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2">
        <div className="flex items-center gap-2 text-xs text-amber-200">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
          <span>
            {conflicts.length > 0
              ? `${conflicts.length} conflicted file(s) require resolution before committing.`
              : "All conflicts resolved. Confirm below to complete the merge commit."}
          </span>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => void onAbortMerge()}
          className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/15 px-2 py-1 text-[11px] font-medium text-rose-200 hover:bg-rose-500/25 disabled:opacity-50"
        >
          <RotateCcw className="h-3 w-3" />
          Abort Merge
        </button>
      </div>

      {conflicts.length > 0 && active && (
        <>
          <div className="flex flex-wrap gap-1.5">
            {conflicts.map((conflict) => (
              <button
                key={conflict.path}
                type="button"
                onClick={() => setSelectedPath(conflict.path)}
                className={`rounded px-2 py-1 text-[11px] font-mono transition ${
                  active.path === conflict.path
                    ? "bg-amber-500/25 text-amber-100 border border-amber-400/50"
                    : "bg-slate-900 text-slate-300 border border-slate-800 hover:bg-slate-800"
                }`}
              >
                {conflict.path}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <div className="rounded border border-slate-800 bg-slate-950/70 p-2">
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                Base (Common Ancestor)
              </div>
              <pre className="max-h-28 overflow-auto whitespace-pre-wrap font-mono text-[10px] text-slate-400">
                {active.baseContent ?? "(not in base)"}
              </pre>
            </div>
            <div className="rounded border border-sky-500/30 bg-slate-950/70 p-2">
              <div className="mb-1 flex items-center justify-between">
                <span className="text-[10px] font-semibold uppercase tracking-wide text-sky-300">
                  Current (Ours)
                </span>
                {active.currentContent !== null && (
                  <button
                    type="button"
                    onClick={() =>
                      setDrafts((prev) => ({
                        ...prev,
                        [active.path]: active.currentContent ?? "",
                      }))
                    }
                    className="rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] text-sky-200 hover:bg-sky-500/30"
                  >
                    Accept Current
                  </button>
                )}
              </div>
              <pre className="max-h-28 overflow-auto whitespace-pre-wrap font-mono text-[10px] text-slate-200">
                {active.currentContent ?? "(deleted in current)"}
              </pre>
            </div>
            <div className="rounded border border-emerald-500/30 bg-slate-950/70 p-2">
              <div className="mb-1 flex items-center justify-between">
                <span className="text-[10px] font-semibold uppercase tracking-wide text-emerald-300">
                  Incoming (Theirs)
                </span>
                {active.incomingContent !== null && (
                  <button
                    type="button"
                    onClick={() =>
                      setDrafts((prev) => ({
                        ...prev,
                        [active.path]: active.incomingContent ?? "",
                      }))
                    }
                    className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] text-emerald-200 hover:bg-emerald-500/30"
                  >
                    Accept Incoming
                  </button>
                )}
              </div>
              <pre className="max-h-28 overflow-auto whitespace-pre-wrap font-mono text-[10px] text-slate-200">
                {active.incomingContent ?? "(deleted in incoming)"}
              </pre>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label
                htmlFor="conflict-resolution-editor"
                className="text-[11px] font-medium text-slate-300"
              >
                Resolved Content ({active.path})
              </label>
              {activeHasMarkers ? (
                <span className="text-[10px] font-medium text-rose-400">
                  Remove all &lt;&lt;&lt;&lt;&lt;&lt;&lt; / ======= / &gt;&gt;&gt;&gt;&gt;&gt;&gt; markers before resolving
                </span>
              ) : (
                <span className="text-[10px] font-medium text-emerald-400">
                  No conflict markers detected
                </span>
              )}
            </div>
            <textarea
              id="conflict-resolution-editor"
              value={activeDraft}
              onChange={(e) =>
                setDrafts((prev) => ({ ...prev, [active.path]: e.target.value }))
              }
              rows={8}
              className="w-full rounded-md border border-slate-700 bg-slate-950 p-2 font-mono text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
            />
            <button
              type="button"
              disabled={busy || activeHasMarkers}
              onClick={() => void onResolveFile(active.path, activeDraft)}
              className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Check className="h-3.5 w-3.5" />
              Mark Resolved &amp; Stage
            </button>
          </div>
        </>
      )}

      {mergeInProgress && conflicts.length === 0 && (
        <div className="space-y-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3">
          <div className="text-xs font-medium text-emerald-200">
            Complete Merge Commit
          </div>
          <input
            type="text"
            value={mergeMessage}
            onChange={(e) => setMergeMessage(e.target.value)}
            placeholder="Merge commit message"
            className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
          />
          <label className="flex items-center gap-2 text-[11px] text-slate-200">
            <input
              type="checkbox"
              checked={confirmMerge}
              onChange={(e) => setConfirmMerge(e.target.checked)}
            />
            Confirm creating the final merge commit
          </label>
          <button
            type="button"
            disabled={busy || !confirmMerge || !mergeMessage.trim()}
            onClick={() => void onCompleteMerge(mergeMessage.trim())}
            className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            <GitMerge className="h-3.5 w-3.5" />
            Complete Merge Commit
          </button>
        </div>
      )}
    </div>
  );
}
