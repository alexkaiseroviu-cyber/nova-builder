import {
  ChevronRight,
  Cpu,
  Database,
  FolderKanban,
  Puzzle,
  Settings,
  Sparkles,
} from "lucide-react";
import { useApp } from "../../state/appServices";

export function TopNav() {
  const { view, setView, activeProject, backendInfo } = useApp();

  return (
    <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-slate-800/90 bg-slate-950/95 px-4 backdrop-blur-sm sm:px-6">
      <div className="flex min-w-0 items-center gap-3">
        <button
          type="button"
          onClick={() => setView("dashboard")}
          className="flex items-center gap-2.5 rounded-lg py-1 pr-2 text-left transition hover:opacity-90"
        >
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-500 to-cyan-500 text-white shadow-md shadow-indigo-500/20">
            <Sparkles className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="leading-tight">
            <div className="flex items-center gap-2">
              <span className="text-sm font-bold tracking-wide text-white">
                NOVA BUILDER
              </span>
              <span className="hidden rounded border border-indigo-500/30 bg-indigo-500/10 px-1.5 py-0.5 text-[10px] font-semibold tracking-wider text-indigo-300 uppercase sm:inline-block">
                Platform
              </span>
            </div>
            <p className="hidden text-[11px] text-slate-400 sm:block">
              Self-Owned AI App Platform
            </p>
          </div>
        </button>

        {view === "workspace" && activeProject && (
          <div className="hidden min-w-0 items-center gap-1.5 text-sm text-slate-400 md:flex">
            <ChevronRight className="h-4 w-4 shrink-0 text-slate-600" />
            <span className="truncate font-medium text-slate-200">
              {activeProject.name}
            </span>
          </div>
        )}
      </div>

      <nav className="flex items-center gap-1.5 sm:gap-2" aria-label="Primary">
        <span
          title={backendInfo.details}
          className="hidden items-center gap-1.5 rounded-md border border-slate-800 bg-slate-900/80 px-2.5 py-1 text-xs text-slate-400 lg:inline-flex"
        >
          <Database className="h-3.5 w-3.5 text-emerald-400" />
          {backendInfo.persistent ? "IndexedDB" : "In-Memory"}
        </span>

        <button
          type="button"
          onClick={() => setView("dashboard")}
          aria-current={view === "dashboard" ? "page" : undefined}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition sm:text-sm ${
            view === "dashboard"
              ? "bg-slate-800 text-white"
              : "text-slate-400 hover:bg-slate-900 hover:text-slate-200"
          }`}
        >
          <FolderKanban className="h-4 w-4" aria-hidden="true" />
          <span>Projects</span>
        </button>

        <button
          type="button"
          onClick={() => setView("omniemu")}
          aria-current={view === "omniemu" ? "page" : undefined}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition sm:text-sm ${
            view === "omniemu"
              ? "bg-slate-800 text-white"
              : "text-slate-400 hover:bg-slate-900 hover:text-slate-200"
          }`}
        >
          <Cpu className="h-4 w-4" aria-hidden="true" />
          <span>OMNIEMU Lab</span>
        </button>

        <button
          type="button"
          onClick={() => setView("plugins")}
          aria-current={view === "plugins" ? "page" : undefined}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition sm:text-sm ${
            view === "plugins"
              ? "bg-slate-800 text-white"
              : "text-slate-400 hover:bg-slate-900 hover:text-slate-200"
          }`}
        >
          <Puzzle className="h-4 w-4" aria-hidden="true" />
          <span>Plugins</span>
        </button>

        <button
          type="button"
          onClick={() => setView("settings")}
          aria-current={view === "settings" ? "page" : undefined}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition sm:text-sm ${
            view === "settings"
              ? "bg-slate-800 text-white"
              : "text-slate-400 hover:bg-slate-900 hover:text-slate-200"
          }`}
        >
          <Settings className="h-4 w-4" aria-hidden="true" />
          <span>Settings</span>
        </button>
      </nav>
    </header>
  );
}
