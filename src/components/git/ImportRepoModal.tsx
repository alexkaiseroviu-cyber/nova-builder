import { useState, type ChangeEvent, type FormEvent } from "react";
import { useAccessibleDialog } from "../common/useAccessibleDialog";
import { FolderOpen, GitBranch, Globe, Upload, X } from "lucide-react";
import type { GitImportResult } from "../../core/git/contracts";
import type { GitClient } from "../../core/git/gitClient";

interface ImportRepoModalProps {
  open: boolean;
  gitClient: GitClient;
  onClose: () => void;
  onImported: (result: GitImportResult) => Promise<void>;
}

type ImportMode = "remote" | "local" | "zip";

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 8192;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function ImportRepoModal({
  open,
  gitClient,
  onClose,
  onImported,
}: ImportRepoModalProps) {
  const [mode, setMode] = useState<ImportMode>("remote");
  const [projectName, setProjectName] = useState("");
  const [remoteUrl, setRemoteUrl] = useState("");
  const [branch, setBranch] = useState("");
  const [localPath, setLocalPath] = useState("");
  const [zipBase64, setZipBase64] = useState<string>("");
  const [zipFileName, setZipFileName] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dialogRef = useAccessibleDialog({ open, onClose, disabled: busy });

  if (!open) return null;

  const handleZipSelect = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setZipFileName(file.name);
    if (!projectName.trim()) {
      setProjectName(file.name.replace(/.zip$/i, ""));
    }
    const buf = await file.arrayBuffer();
    setZipBase64(arrayBufferToBase64(buf));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const projectId = crypto.randomUUID();

    try {
      let result: GitImportResult;
      if (mode === "remote") {
        if (!remoteUrl.trim()) {
          throw new Error("Enter an HTTPS repository URL.");
        }
        result = await gitClient.importFromRemote(projectId, remoteUrl.trim(), {
          projectName: projectName.trim() || undefined,
          branch: branch.trim() || undefined,
        });
      } else if (mode === "local") {
        if (!localPath.trim()) {
          throw new Error("Enter a local directory path.");
        }
        result = await gitClient.importFromLocalPath(
          projectId,
          localPath.trim(),
          projectName.trim() || undefined
        );
      } else {
        if (!zipBase64) {
          throw new Error("Select a ZIP archive to import.");
        }
        result = await gitClient.importFromZip(
          projectId,
          zipBase64,
          projectName.trim() || undefined
        );
      }

      await onImported(result);
      onClose();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Repository import failed."
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Import Git Repository"
    >
      <div ref={dialogRef} tabIndex={-1} className="w-full max-w-lg rounded-xl border border-slate-800 bg-slate-900 shadow-2xl outline-none">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <GitBranch className="h-4 w-4 text-indigo-400" />
            Import Repository
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 p-5">
          {/* Mode selector */}
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                ["remote", "HTTPS Remote", Globe],
                ["local", "Local Folder", FolderOpen],
                ["zip", "ZIP Archive", Upload],
              ] as const
            ).map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setMode(id);
                  setError(null);
                }}
                className={`flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition ${
                  mode === id
                    ? "border-indigo-500 bg-indigo-500/15 text-indigo-200"
                    : "border-slate-800 bg-slate-950 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            ))}
          </div>

          <div>
            <label
              htmlFor="import-project-name"
              className="mb-1 block text-xs font-medium text-slate-300"
            >
              Project Name (optional)
            </label>
            <input
              id="import-project-name"
              type="text"
              value={projectName}
              onChange={(e) => setProjectName(e.target.value)}
              placeholder="Auto-detected from repository"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          {mode === "remote" && (
            <div className="space-y-3">
              <div>
                <label
                  htmlFor="import-remote-url"
                  className="mb-1 block text-xs font-medium text-slate-300"
                >
                  HTTPS Repository URL
                </label>
                <input
                  id="import-remote-url"
                  type="text"
                  value={remoteUrl}
                  onChange={(e) => setRemoteUrl(e.target.value)}
                  placeholder="https://github.com/owner/repository.git"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                />
              </div>
              <div>
                <label
                  htmlFor="import-remote-branch"
                  className="mb-1 block text-xs font-medium text-slate-300"
                >
                  Branch (optional)
                </label>
                <input
                  id="import-remote-branch"
                  type="text"
                  value={branch}
                  onChange={(e) => setBranch(e.target.value)}
                  placeholder="Default branch"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                />
              </div>
              <p className="text-[11px] text-slate-400">
                Clones safely with Git hooks disabled. Private repositories use
                server-side <span className="font-mono">GITHUB_TOKEN</span> or{" "}
                <span className="font-mono">GIT_TOKEN</span> from the gateway{" "}
                <span className="font-mono">.env</span>.
              </p>
            </div>
          )}

          {mode === "local" && (
            <div>
              <label
                htmlFor="import-local-path"
                className="mb-1 block text-xs font-medium text-slate-300"
              >
                Local Directory Path
              </label>
              <input
                id="import-local-path"
                type="text"
                value={localPath}
                onChange={(e) => setLocalPath(e.target.value)}
                placeholder="/path/to/existing-project"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
              />
              <p className="mt-1.5 text-[11px] text-slate-400">
                Preserves existing <span className="font-mono">.git</span>{" "}
                history while excluding <span className="font-mono">.env</span>,
                secrets, symlinks, and <span className="font-mono">node_modules</span>.
              </p>
            </div>
          )}

          {mode === "zip" && (
            <div>
              <label
                htmlFor="import-zip-input"
                className="mb-1 block text-xs font-medium text-slate-300"
              >
                ZIP Archive
              </label>
              <input
                id="import-zip-input"
                type="file"
                accept=".zip,application/zip"
                onChange={(e) => void handleZipSelect(e)}
                className="block w-full text-xs text-slate-300 file:mr-3 file:rounded-md file:border-0 file:bg-slate-800 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-slate-200 hover:file:bg-slate-700"
              />
              {zipFileName && (
                <p className="mt-1 text-[11px] text-emerald-300">
                  Selected: {zipFileName}
                </p>
              )}
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              <GitBranch className="h-3.5 w-3.5" />
              {busy ? "Importing..." : "Import Repository"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
