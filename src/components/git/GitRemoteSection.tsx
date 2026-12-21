import { useState } from "react";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Cloud,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import type {
  GitAuthStatus,
  GitRemote,
  GitStatus,
} from "../../core/git/contracts";

interface GitRemoteSectionProps {
  remotes: GitRemote[];
  status: GitStatus;
  authStatus: GitAuthStatus | null;
  busy: boolean;
  onAddRemote: (name: string, url: string) => Promise<void>;
  onRemoveRemote: (name: string) => Promise<void>;
  onFetch: (remote: string) => Promise<void>;
  onPull: (remote: string) => Promise<void>;
  onPush: (remote: string) => Promise<void>;
}

export function GitRemoteSection({
  remotes,
  status,
  authStatus,
  busy,
  onAddRemote,
  onRemoveRemote,
  onFetch,
  onPull,
  onPush,
}: GitRemoteSectionProps) {
  const [name, setName] = useState("origin");
  const [url, setUrl] = useState("");
  const [selectedRemote, setSelectedRemote] = useState(
    remotes[0]?.name ?? "origin"
  );

  const activeRemote =
    remotes.find((r) => r.name === selectedRemote)?.name ??
    remotes[0]?.name ??
    "";

  return (
    <div className="space-y-3" data-testid="git-remote-section">
      {/* Server-side credential security status */}
      <div className="flex items-start gap-2 rounded-lg border border-slate-800 bg-slate-900/60 p-2.5 text-[11px] text-slate-300">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
        <div>
          <div className="font-medium text-slate-200">
            Server-Side Git Authentication
          </div>
          <div className="text-slate-400">
            {authStatus?.hasServerGitToken
              ? `Configured via gateway ${authStatus.tokenSource}. Tokens stay server-side and are never stored in browser storage or .git/config.`
              : "No GITHUB_TOKEN / GIT_TOKEN configured in gateway .env. Public HTTPS fetches work; authenticated pushes require a server-side token in .env."}
          </div>
        </div>
      </div>

      {/* Configured remotes */}
      {remotes.length > 0 ? (
        <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-900/50 p-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
              Remotes
            </span>
            {status.upstream && (
              <span className="text-[10px] text-slate-400">
                Tracking <span className="font-mono text-indigo-300">{status.upstream}</span>{" "}
                ({status.ahead} ahead, {status.behind} behind)
              </span>
            )}
          </div>

          <div className="space-y-1.5">
            {remotes.map((remote) => (
              <div
                key={remote.name}
                className="flex items-center justify-between gap-2 rounded border border-slate-800 bg-slate-950/70 px-2.5 py-1.5 text-xs"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 font-medium text-slate-100">
                    <Cloud className="h-3.5 w-3.5 text-sky-400" />
                    {remote.name}
                  </div>
                  <div className="truncate font-mono text-[10px] text-slate-400">
                    {remote.fetchUrl}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void onRemoveRemote(remote.name)}
                  className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-rose-400"
                  title="Remove remote"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>

          {/* Fetch / Pull / Push controls */}
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            {remotes.length > 1 && (
              <select
                value={activeRemote}
                onChange={(e) => setSelectedRemote(e.target.value)}
                className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200"
              >
                {remotes.map((r) => (
                  <option key={r.name} value={r.name}>
                    {r.name}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              disabled={busy || !activeRemote}
              onClick={() => void onFetch(activeRemote)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Fetch
            </button>
            <button
              type="button"
              disabled={busy || !activeRemote}
              onClick={() => void onPull(activeRemote)}
              className="inline-flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-500/15 px-2.5 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-50"
            >
              <ArrowDownToLine className="h-3.5 w-3.5" />
              Pull
            </button>
            <button
              type="button"
              disabled={busy || !activeRemote || status.conflicted.length > 0}
              onClick={() => void onPush(activeRemote)}
              className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              <ArrowUpFromLine className="h-3.5 w-3.5" />
              Push
            </button>
          </div>
        </div>
      ) : (
        <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-3 text-xs text-slate-400">
          No remote configured. Add an HTTPS repository URL below to enable Fetch, Pull, and Push.
        </div>
      )}

      {/* Add remote form */}
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!name.trim() || !url.trim()) return;
          await onAddRemote(name.trim(), url.trim());
          setUrl("");
        }}
        className="space-y-2 rounded-lg border border-slate-800 bg-slate-900/50 p-2.5"
      >
        <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
          Add / Update Remote
        </div>
        <div className="flex gap-1.5">
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="origin"
            className="w-24 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
          />
          <input
            type="text"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://github.com/owner/repo.git"
            className="flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
          />
        </div>
        <button
          type="submit"
          disabled={busy || !name.trim() || !url.trim()}
          className="inline-flex items-center gap-1 rounded-md bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
        >
          <Plus className="h-3.5 w-3.5" />
          Save Remote
        </button>
      </form>
    </div>
  );
}
