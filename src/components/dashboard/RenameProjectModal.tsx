import { useEffect, useState, type FormEvent } from "react";
import { Pencil, X } from "lucide-react";
import { useAccessibleDialog } from "../common/useAccessibleDialog";
import type { Project } from "../../core/projects/models";

interface RenameProjectModalProps {
  project: Project | null;
  onClose: () => void;
  onRename: (projectId: string, nextName: string) => Promise<void>;
}

export function RenameProjectModal({
  project,
  onClose,
  onRename,
}: RenameProjectModalProps) {
  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (project) {
      setName(project.name);
      setLocalError(null);
    }
  }, [project]);

  const dialogRef = useAccessibleDialog({ open: Boolean(project), onClose, disabled: submitting });

  if (!project) return null;

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setLocalError(null);
    setSubmitting(true);
    try {
      await onRename(project.id, name);
      onClose();
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : "Failed to rename project."
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="rename-project-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-xs"
    >
      <div ref={dialogRef} tabIndex={-1} className="w-full max-w-md rounded-xl border border-slate-800 bg-slate-900 shadow-2xl outline-none">
        <div className="flex items-center justify-between border-b border-slate-800 px-6 py-4">
          <div className="flex items-center gap-2">
            <Pencil className="h-4 w-4 text-indigo-400" />
            <h2
              id="rename-project-title"
              className="text-base font-semibold text-white"
            >
              Rename Project
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close rename dialog"
            className="rounded-lg p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-6">
          {localError && (
            <div
              role="alert"
              className="rounded-lg border border-rose-500/40 bg-rose-950/50 px-3.5 py-2.5 text-xs text-rose-200"
            >
              {localError}
            </div>
          )}

          <div>
            <label
              htmlFor="rename-project-input"
              className="block text-xs font-medium tracking-wide text-slate-300 uppercase"
            >
              New Name
            </label>
            <input
              id="rename-project-input"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
              required
              maxLength={80}
              className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div className="flex justify-end gap-2.5 pt-2">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-sm font-medium text-slate-200 transition hover:bg-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-indigo-500 disabled:opacity-50"
            >
              {submitting ? "Saving..." : "Save Name"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
