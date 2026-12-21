import { useMemo, useState } from "react";
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  Layers,
  Search,
} from "lucide-react";
import type { VisualTreeNode } from "../../core/visual-editor/contracts";

interface VisualComponentTreeProps {
  tree: VisualTreeNode[];
  selectedId: string | null;
  onSelectElement: (elementId: string) => void;
  onHoverElement?: (elementId: string | null) => void;
}

function nodeMatchesQuery(node: VisualTreeNode, query: string): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  if (node.tagName.toLowerCase().includes(q)) return true;
  if (node.label.toLowerCase().includes(q)) return true;
  if (node.semanticRole.toLowerCase().includes(q)) return true;
  if (node.textPreview.toLowerCase().includes(q)) return true;
  if (node.className.toLowerCase().includes(q)) return true;
  return node.children.some((c) => nodeMatchesQuery(c, q));
}

function collectExpandableIds(nodes: readonly VisualTreeNode[]): string[] {
  const ids: string[] = [];
  const walk = (list: readonly VisualTreeNode[]) => {
    for (const n of list) {
      if (n.children.length > 0) {
        ids.push(n.id);
        walk(n.children);
      }
    }
  };
  walk(nodes);
  return ids;
}

export function VisualComponentTree({
  tree,
  selectedId,
  onSelectElement,
  onHoverElement,
}: VisualComponentTreeProps) {
  const [search, setSearch] = useState("");
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());

  const filteredTree = useMemo(() => {
    const q = search.trim();
    if (!q) return tree;
    const filterNodes = (nodes: VisualTreeNode[]): VisualTreeNode[] =>
      nodes
        .filter((n) => nodeMatchesQuery(n, q))
        .map((n) => ({
          ...n,
          children: filterNodes(n.children),
        }));
    return filterNodes(tree);
  }, [tree, search]);

  const toggleCollapse = (id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const renderNode = (node: VisualTreeNode) => {
    const hasChildren = node.children.length > 0;
    const isCollapsed = collapsedIds.has(node.id) && search.trim() === "";
    const isSelected = selectedId === node.id;

    return (
      <div key={node.id} role="treeitem" aria-selected={isSelected}>
        <div
          style={{ paddingLeft: `${node.depth * 12 + 6}px` }}
          className={
            "group flex items-center gap-1 rounded px-1.5 py-1 text-xs transition " +
            (isSelected
              ? "bg-indigo-600/25 text-indigo-100 ring-1 ring-indigo-500/40"
              : "text-slate-300 hover:bg-slate-800/80")
          }
          onMouseEnter={() => onHoverElement?.(node.id)}
          onMouseLeave={() => onHoverElement?.(null)}
        >
          {hasChildren ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                toggleCollapse(node.id);
              }}
              aria-label={isCollapsed ? `Expand ${node.tagName}` : `Collapse ${node.tagName}`}
              className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-slate-400 hover:bg-slate-700 hover:text-slate-100"
            >
              {isCollapsed ? (
                <ChevronRight className="h-3 w-3" />
              ) : (
                <ChevronDown className="h-3 w-3" />
              )}
            </button>
          ) : (
            <span className="h-4 w-4 shrink-0" />
          )}

          <button
            type="button"
            onClick={() => onSelectElement(node.id)}
            className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
          >
            <span className="font-mono text-[11px] font-medium text-sky-300">
              &lt;{node.label}&gt;
            </span>
            {node.textPreview && (
              <span className="truncate text-[11px] text-slate-400">
                "{node.textPreview}"
              </span>
            )}
          </button>

          {!node.mapped && (
            <span
              className="inline-flex shrink-0 items-center gap-0.5 rounded bg-amber-500/15 px-1 py-0.5 text-[9px] font-medium text-amber-300"
              title={node.unmappedReason ?? "Element cannot be mapped to editable source"}
            >
              <AlertCircle className="h-2.5 w-2.5" />
              unmapped
            </span>
          )}
        </div>

        {hasChildren && !isCollapsed && (
          <div role="group">{node.children.map(renderNode)}</div>
        )}
      </div>
    );
  };

  return (
    <div className="flex h-full flex-col overflow-hidden bg-slate-950">
      <div className="flex items-center gap-1.5 border-b border-slate-800 bg-slate-900/60 px-2.5 py-1.5">
        <Search className="h-3.5 w-3.5 shrink-0 text-slate-500" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filter tree by tag or text..."
          aria-label="Filter component tree"
          className="min-w-0 flex-1 bg-transparent text-xs text-slate-200 placeholder-slate-500 focus:outline-none"
        />
        <button
          type="button"
          onClick={() => setCollapsedIds(new Set())}
          className="text-[10px] text-slate-400 hover:text-slate-200"
          title="Expand all"
        >
          Expand
        </button>
        <button
          type="button"
          onClick={() => setCollapsedIds(new Set(collectExpandableIds(tree)))}
          className="text-[10px] text-slate-400 hover:text-slate-200"
          title="Collapse all"
        >
          Collapse
        </button>
      </div>

      <div
        role="tree"
        aria-label="Visual component tree"
        className="flex-1 overflow-y-auto p-1.5"
      >
        {filteredTree.length === 0 ? (
          <div className="flex flex-col items-center justify-center p-6 text-center text-slate-500">
            <Layers className="mb-1.5 h-5 w-5 text-slate-600" />
            <p className="text-xs">
              {tree.length === 0
                ? "Start Live Preview to inspect the rendered component tree."
                : "No elements match your search."}
            </p>
          </div>
        ) : (
          filteredTree.map(renderNode)
        )}
      </div>
    </div>
  );
}
