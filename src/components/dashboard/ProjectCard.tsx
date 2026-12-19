import {
  Clock,
  FileCode2,
  FolderOpen,
  Pencil,
  Trash2,
} from "lucide-react";
import type { Project } from "../../core/projects/models";

interface ProjectCardProps {
  project: Project;
  onOpen: (projectId: string) => void;
  onRename: (project: Project) => void;
  onDelete: (project: Project) => void;
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function ProjectCard({
  project,
  onOpen,
  onRename,
  onDelete,
}: ProjectCardProps) {
  return (
    <article className="group flex flex-col justify-between rounded-xl border border-slate-800/90 bg-slate-900/70 p-5 transition hover:border-indigo-500/50 hover:bg-slate-900">
      <div>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="truncate text-base font-semibold text-white">
              {project.name}
            </h3>
            <span className="mt-1 inline-block rounded-md border border-slate-700/80 bg-slate-800/80 px-2 py-0.5 text-[11px] font-medium text-cyan-300">
              {project.metadata.framework}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => onRename(project)}
              aria-label={`Rename ${project.name}`}
              title="Rename project"
              className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
            >
              <Pencil className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => onDelete(project)}
              aria-label={`Delete ${project.name}`}
              title="Delete project"
              className="rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-500/15 hover:text-rose-400"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        </div>

        <p className="mt-3 line-clamp-2 min-h-[2.5rem] text-sm text-slate-400">
          {project.description || "No description provided."}
        </p>
      </div>

      <div className="mt-5 flex items-center justify-between border-t border-slate-800/80 pt-3.5">
        <div className="flex items-center gap-3 text-xs text-slate-400">
          <span className="inline-flex items-center gap-1">
            <FileCode2 className="h-3.5 w-3.5 text-slate-500" />
            {project.files.length} {project.files.length === 1 ? "file" : "files"}
          </span>
          <span className="inline-flex items-center gap-1">
            <Clock className="h-3.5 w-3.5 text-slate-500" />
            {formatTimestamp(project.updatedAt)}
          </span>
        </div>

        <button
          type="button"
          onClick={() => onOpen(project.id)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600/90 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-indigo-500"
        >
          <FolderOpen className="h-3.5 w-3.5" />
          Open
        </button>
      </div>
    </article>
  );
}
