import { useMemo, useState } from "react";
import { FileCode2, Search, X } from "lucide-react";
import { searchProjectFiles } from "../../core/filesystem/search";
import type { ProjectFile } from "../../core/projects/models";

interface SearchPanelProps {
  files: ProjectFile[];
  drafts: Record<string, string>;
  onJumpToMatch: (path: string, line: number) => void;
}

export function SearchPanel({
  files,
  drafts,
  onJumpToMatch,
}: SearchPanelProps) {
  const [query, setQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);

  const liveFiles = useMemo(
    () =>
      files.map((file) => {
        const draft = drafts[file.path];
        return draft !== undefined ? { ...file, content: draft } : file;
      }),
    [files, drafts]
  );

  const summary = useMemo(
    () => searchProjectFiles(liveFiles, query, { caseSensitive }),
    [liveFiles, query, caseSensitive]
  );

  return (
    <div
      aria-label="Project search"
      className="flex flex-1 flex-col overflow-hidden"
    >
      <div className="border-b border-slate-800 p-2.5">
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              aria-label="Search across project files"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search in files..."
              className="w-full rounded-md border border-slate-700 bg-slate-950 py-1.5 pr-7 pl-8 text-xs text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
            />
            {query && (
              <button
                type="button"
                aria-label="Clear search query"
                onClick={() => setQuery("")}
                className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-slate-500 hover:text-slate-200"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
          <button
            type="button"
            aria-label="Toggle case sensitive search"
            aria-pressed={caseSensitive}
            onClick={() => setCaseSensitive((prev) => !prev)}
            title="Match Case"
            className={`rounded-md border px-2 py-1.5 font-mono text-[11px] font-semibold transition ${
              caseSensitive
                ? "border-indigo-500 bg-indigo-600/25 text-indigo-200"
                : "border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200"
            }`}
          >
            Aa
          </button>
        </div>

        {query.trim() && (
          <div className="mt-1.5 text-[11px] text-slate-400">
            {summary.totalMatches === 0
              ? "No matches found"
              : `${summary.totalMatches} match${
                  summary.totalMatches === 1 ? "" : "es"
                } in ${summary.filesMatched} file${
                  summary.filesMatched === 1 ? "" : "s"
                }${summary.truncated ? " (capped)" : ""}`}
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-2">
        {!query.trim() ? (
          <p className="px-2 py-6 text-center text-xs text-slate-500">
            Type to search across all {files.length} project files.
          </p>
        ) : summary.results.length === 0 ? (
          <p className="px-2 py-6 text-center text-xs text-slate-500">
            No results for &ldquo;{query}&rdquo;.
          </p>
        ) : (
          <div className="space-y-2.5">
            {summary.results.map((fileResult) => (
              <div
                key={fileResult.path}
                className="rounded-md border border-slate-800/80 bg-slate-950/60"
              >
                <div className="flex items-center justify-between border-b border-slate-800/70 px-2.5 py-1.5 text-[11px]">
                  <span className="flex min-w-0 items-center gap-1.5 font-mono text-slate-200">
                    <FileCode2 className="h-3 w-3 shrink-0 text-indigo-400" />
                    <span className="truncate">{fileResult.path}</span>
                  </span>
                  <span className="ml-2 shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                    {fileResult.matches.length}
                  </span>
                </div>
                <ul className="divide-y divide-slate-800/50">
                  {fileResult.matches.map((match, idx) => (
                    <li key={`${match.path}:${match.line}:${match.column}:${idx}`}>
                      <button
                        type="button"
                        onClick={() => onJumpToMatch(match.path, match.line)}
                        className="flex w-full items-baseline gap-2 px-2.5 py-1.5 text-left font-mono text-[11px] text-slate-300 transition hover:bg-indigo-600/15"
                      >
                        <span className="w-7 shrink-0 text-right text-[10px] text-slate-500">
                          :{match.line}
                        </span>
                        <span className="min-w-0 flex-1 truncate">
                          <span className="text-slate-400">{match.before}</span>
                          <mark className="rounded bg-amber-400/25 px-0.5 text-amber-200">
                            {match.matchText}
                          </mark>
                          <span className="text-slate-400">{match.after}</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
