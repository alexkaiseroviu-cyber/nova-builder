import { useMemo, useState } from "react";
import {
  Cpu,
  FolderPlus,
  GitBranch,
  Plus,
  Rocket,
  Search,
  ShieldCheck,
} from "lucide-react";
import type { CreateProjectInput, Project } from "../../core/projects/models";
import { useApp } from "../../state/appServices";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { ErrorBanner } from "../common/ErrorBanner";
import { LoadingSpinner } from "../common/LoadingSpinner";
import { CreateProjectModal } from "./CreateProjectModal";
import { ImportRepoModal } from "../git/ImportRepoModal";
import { ProjectCard } from "./ProjectCard";
import { RenameProjectModal } from "./RenameProjectModal";

export function DashboardView() {
  const {
    projects,
    isLoading,
    error,
    clearError,
    refreshProjects,
    createProject,
    importProjectFromFiles,
    openProject,
    gitClient,
    renameProject,
    deleteProject,
    aiRegistry,
    deploymentRegistry,
    backendInfo,
  } = useApp();

  const [searchQuery, setSearchQuery] = useState("");
  const [templateFilter, setTemplateFilter] = useState<string>("all");
  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<Project | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Project | null>(null);
  const [deleting, setDeleting] = useState(false);

  const filteredProjects = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return projects.filter((project) => {
      if (
        templateFilter !== "all" &&
        project.metadata.templateId !== templateFilter
      ) {
        return false;
      }
      if (!query) return true;
      return (
        project.name.toLowerCase().includes(query) ||
        project.description.toLowerCase().includes(query) ||
        project.metadata.framework.toLowerCase().includes(query)
      );
    });
  }, [projects, searchQuery, templateFilter]);

  const aiCount = aiRegistry.list().length;
  const deployCount = deploymentRegistry.list().length;

  const handleCreate = async (input: CreateProjectInput) => {
    const created = await createProject(input);
    await openProject(created.id);
  };

  const handleRename = async (projectId: string, nextName: string) => {
    await renameProject(projectId, nextName);
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteProject(deleteTarget.id);
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6">
      <div className="flex flex-col justify-between gap-4 border-b border-slate-800/80 pb-6 sm:flex-row sm:items-end">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">
            Projects Dashboard
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Local-first, user-owned application workspaces persisted in{" "}
            <span className="text-slate-200">{backendInfo.label}</span>.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setImportOpen(true)}
            className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-4 py-2.5 text-sm font-medium text-slate-200 transition hover:border-indigo-500/60 hover:bg-slate-800 hover:text-white"
          >
            <GitBranch className="h-4 w-4 text-indigo-400" />
            Import Repo
          </button>
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white shadow-lg shadow-indigo-600/20 transition hover:bg-indigo-500"
          >
            <Plus className="h-4 w-4" />
            New Project
          </button>
        </div>
      </div>

      {/* Platform status summary strip */}
      <section
        aria-label="Platform capabilities overview"
        className="mt-6 grid gap-3 sm:grid-cols-3"
      >
        <div className="rounded-xl border border-slate-800/80 bg-slate-900/50 p-4">
          <div className="flex items-center gap-2 text-xs font-medium text-slate-400">
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            Storage Ownership
          </div>
          <p className="mt-1.5 text-sm font-semibold text-white">
            {backendInfo.persistent ? "Persistent Local Store" : "In-Memory Store"}
          </p>
          <p className="mt-0.5 text-xs text-slate-400">
            {projects.length} {projects.length === 1 ? "project" : "projects"} stored
            locally
          </p>
        </div>

        <div className="rounded-xl border border-slate-800/80 bg-slate-900/50 p-4">
          <div className="flex items-center gap-2 text-xs font-medium text-slate-400">
            <Cpu className="h-4 w-4 text-indigo-400" />
            AI Provider Engine
          </div>
          <p className="mt-1.5 text-sm font-semibold text-white">
            {aiCount} Providers Registered
          </p>
          <p className="mt-0.5 text-xs text-slate-400">
            5 live gateway adapters · Local & cloud
          </p>
        </div>

        <div className="rounded-xl border border-slate-800/80 bg-slate-900/50 p-4">
          <div className="flex items-center gap-2 text-xs font-medium text-slate-400">
            <Rocket className="h-4 w-4 text-cyan-400" />
            Deployment Connectors
          </div>
          <p className="mt-1.5 text-sm font-semibold text-white">
            {deployCount} Targets Registered
          </p>
          <p className="mt-0.5 text-xs text-slate-400">
            Portable export live · Cloud connectors in Phase 9
          </p>
        </div>
      </section>

      {error && (
        <div className="mt-6">
          <ErrorBanner
            message={error}
            onDismiss={clearError}
            onRetry={() => void refreshProjects()}
          />
        </div>
      )}

      {/* Search & Filter bar */}
      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search projects by name, description, or framework..."
            aria-label="Search projects"
            className="w-full rounded-lg border border-slate-800 bg-slate-900 py-2 pr-3.5 pl-10 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
          />
        </div>

        <select
          aria-label="Filter by template"
          value={templateFilter}
          onChange={(e) => setTemplateFilter(e.target.value)}
          className="rounded-lg border border-slate-800 bg-slate-900 px-3.5 py-2 text-sm text-slate-200 focus:border-indigo-500 focus:outline-none"
        >
          <option value="all">All Templates</option>
          <option value="react-web">React Web App</option>
          <option value="blank-ts">Blank TypeScript App</option>
          <option value="fullstack-app">Full-Stack React + Node + SQLite</option>
          <option value="fullstack-api">Node.js API Starter</option>
        </select>
      </div>

      {/* Project Grid / Empty / Loading */}
      <section className="mt-6" aria-label="Project list">
        {isLoading ? (
          <LoadingSpinner label="Loading local projects..." />
        ) : projects.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 bg-slate-900/30 px-6 py-16 text-center">
            <div className="rounded-xl bg-indigo-500/10 p-3 text-indigo-400">
              <FolderPlus className="h-7 w-7" />
            </div>
            <h2 className="mt-4 text-base font-semibold text-white">
              No projects yet
            </h2>
            <p className="mt-1.5 max-w-sm text-sm text-slate-400">
              Create your first NOVA BUILDER workspace with real starter files
              persisted locally in your browser.
            </p>
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="mt-5 inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-indigo-500"
            >
              <Plus className="h-4 w-4" />
              Create First Project
            </button>
          </div>
        ) : filteredProjects.length === 0 ? (
          <div className="rounded-xl border border-slate-800 bg-slate-900/40 px-6 py-12 text-center">
            <p className="text-sm text-slate-300">
              No projects match your current search or filter.
            </p>
            <button
              type="button"
              onClick={() => {
                setSearchQuery("");
                setTemplateFilter("all");
              }}
              className="mt-3 text-xs font-medium text-indigo-400 hover:text-indigo-300"
            >
              Clear filters
            </button>
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {filteredProjects.map((project) => (
              <ProjectCard
                key={project.id}
                project={project}
                onOpen={(id) => void openProject(id)}
                onRename={setRenameTarget}
                onDelete={setDeleteTarget}
              />
            ))}
          </div>
        )}
      </section>

      <ImportRepoModal
        open={importOpen}
        gitClient={gitClient}
        onClose={() => setImportOpen(false)}
        onImported={async (result) => {
          const created = await importProjectFromFiles({
            id: result.projectId,
            name: result.projectName,
            description: `Imported via ${result.sourceType} (branch: ${result.branch})`,
            framework: result.detectedFramework,
            templateId:
              result.detectedRuntime === "fullstack-react-node"
                ? "fullstack-app"
                : result.detectedRuntime === "node-api"
                  ? "fullstack-api"
                  : result.detectedRuntime === "vite-react"
                    ? "react-web"
                    : "blank-ts",
            tags: ["imported", "git", result.sourceType],
            files: result.files,
          });
          await openProject(created.id);
        }}
      />

      <CreateProjectModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreate={handleCreate}
      />

      <RenameProjectModal
        project={renameTarget}
        onClose={() => setRenameTarget(null)}
        onRename={handleRename}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Delete Project"
        description={
          deleteTarget
            ? `Are you sure you want to permanently delete "${deleteTarget.name}" and all ${deleteTarget.files.length} files inside it? This action cannot be undone.`
            : ""
        }
        confirmLabel="Delete Project"
        destructive
        busy={deleting}
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setDeleteTarget(null)}
      />
    </main>
  );
}
