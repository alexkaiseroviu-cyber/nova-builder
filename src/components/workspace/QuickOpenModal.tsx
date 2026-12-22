import { useEffect, useMemo, useState } from "react";
import { FileCode2, Search, X } from "lucide-react";
import { useAccessibleDialog } from "../common/useAccessibleDialog";
import { getBaseName, getParentFolder } from "../../core/filesystem/pathValidation";
import type { FileChangeAction } from "../../core/generation/models";

interface QuickOpenItem {
  path: string;
  pendingAction?: FileChangeAction;
  isVirtualPending?: boolean;
}

interface QuickOpenModalProps {
  open: boolean;
  items: QuickOpenItem[];
  onClose: () => void;
  onSelect: (item: QuickOpenItem) => void;
}

export function QuickOpenModal({
  open,
  items,
  onClose,
  onSelect,
}: QuickOpenModalProps) {
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);

  useEffect(() => {
    if (open) {
      setQuery("");
      setSelectedIndex(0);
    }
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => item.path.toLowerCase().includes(q));
  }, [items, query]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  const dialogRef = useAccessibleDialog({ open, onClose });

  if (!open) return null;

  return (
    <div
      role="dialog"
      ref={dialogRef}
      aria-modal="true"
      aria-label="Quick Open file"
      className="fixed inset-0 z-50 flex items-start justify-center bg-slate-950/70 px-4 pt-20 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-xl border border-slate-700 bg-slate-900 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-slate-800 px-3 py-2.5">
          <Search className="h-4 w-4 text-indigo-400" />
          <input
            type="text"
            aria-label="Quick Open file filter"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                onClose();
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                setSelectedIndex((idx) =>
                  filtered.length === 0 ? 0 : (idx + 1) % filtered.length
                );
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setSelectedIndex((idx) =>
                  filtered.length === 0
                    ? 0
                    : (idx - 1 + filtered.length) % filtered.length
                );
              } else if (e.key === "Enter") {
                e.preventDefault();
                const chosen = filtered[selectedIndex];
                if (chosen) {
                  onSelect(chosen);
                  onClose();
                }
              }
            }}
            placeholder="Jump to file by path..."
            autoFocus
            className="flex-1 bg-transparent font-mono text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none"
          />
          <button
            type="button"
            aria-label="Close Quick Open"
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <ul className="max-h-72 overflow-y-auto p-1.5">
          {filtered.length === 0 ? (
            <li className="px-3 py-6 text-center text-xs text-slate-500">
              No files match &ldquo;{query}&rdquo;.
            </li>
          ) : (
            filtered.map((item, idx) => {
              const parent = getParentFolder(item.path);
              const isSelected = idx === selectedIndex;
              return (
                <li key={item.path}>
                  <button
                    type="button"
                    onClick={() => {
                      onSelect(item);
                      onClose();
                    }}
                    className={`flex w-full items-center justify-between rounded-md px-3 py-2 text-left text-xs transition ${
                      isSelected
                        ? "bg-indigo-600/25 text-indigo-100"
                        : "text-slate-300 hover:bg-slate-800/70"
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2 font-mono">
                      <FileCode2 className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                      <span className="font-medium text-slate-100">
                        {getBaseName(item.path)}
                      </span>
                      {parent && (
                        <span className="truncate text-[11px] text-slate-500">
                          {parent}
                        </span>
                      )}
                    </span>
                    {item.pendingAction && (
                      <span className="ml-2 rounded bg-indigo-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-300 uppercase">
                        {item.pendingAction}
                      </span>
                    )}
                  </button>
                </li>
              );
            })
          )}
        </ul>
      </div>
    </div>
  );
}
