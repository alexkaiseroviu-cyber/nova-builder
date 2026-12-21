import { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  Code2,
  GitCompare,
  Plus,
  Trash2,
} from "lucide-react";
import type { PreviewViewport } from "../../core/runtime/contracts";
import type {
  AllowedInsertTag,
  SelectedVisualElement,
  SourceMappingResult,
  VisualEditOperation,
  VisualEditPlan,
} from "../../core/visual-editor/contracts";

interface VisualPropertiesInspectorProps {
  selected: SelectedVisualElement | null;
  mapping: SourceMappingResult | null;
  viewport: PreviewViewport;
  pendingPlan: VisualEditPlan | null;
  editError: string | null;
  onPreviewEdit: (op: VisualEditOperation) => void;
  onApplyEdit: (op: VisualEditOperation, groupKey?: string) => Promise<void>;
  onApplyPendingPlan: () => Promise<void>;
  onDiscardPendingPlan: () => void;
  onOpenDiffViewer?: (plan: VisualEditPlan) => void;
  onJumpToSource?: (filePath: string, line: number) => void;
  onSelectElementId: (elementId: string) => void;
}

const INSERT_TAG_OPTIONS: readonly AllowedInsertTag[] = [
  "div",
  "section",
  "p",
  "h2",
  "h3",
  "button",
  "a",
  "span",
  "ul",
  "li",
  "img",
];

function Section({
  title,
  defaultOpen = true,
  children,
}: {
  title: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="border-b border-slate-800/80">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center justify-between px-3 py-1.5 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-400 hover:bg-slate-900/60 hover:text-slate-200"
      >
        <span>{title}</span>
        <span className="text-[10px]">{open ? "−" : "+"}</span>
      </button>
      {open && <div className="space-y-2 px-3 pb-2.5 pt-1">{children}</div>}
    </div>
  );
}

function PropInput({
  label,
  value,
  placeholder,
  disabled,
  onChange,
  onCommit,
}: {
  label: string;
  value: string;
  placeholder?: string;
  disabled?: boolean;
  onChange: (v: string) => void;
  onCommit: (v: string) => void;
}) {
  const id = `ve-prop-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  return (
    <label htmlFor={id} className="block">
      <span className="mb-0.5 block text-[10px] text-slate-400">{label}</span>
      <input
        id={id}
        type="text"
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        onBlur={() => onCommit(value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onCommit(value);
          }
        }}
        className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[11px] text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none disabled:opacity-40"
      />
    </label>
  );
}

export function VisualPropertiesInspector({
  selected,
  mapping,
  viewport,
  pendingPlan,
  editError,
  onPreviewEdit,
  onApplyEdit,
  onApplyPendingPlan,
  onDiscardPendingPlan,
  onOpenDiffViewer,
  onJumpToSource,
  onSelectElementId,
}: VisualPropertiesInspectorProps) {
  const [textDraft, setTextDraft] = useState("");
  const [classDraft, setClassDraft] = useState("");
  const [responsiveClassDraft, setResponsiveClassDraft] = useState("");
  const [styleDrafts, setStyleDrafts] = useState<Record<string, string>>({});
  const [insertTag, setInsertTag] = useState<AllowedInsertTag>("p");
  const [insertPos, setInsertPos] = useState<"inside" | "after" | "before">("inside");
  const [insertText, setInsertText] = useState("");

  useEffect(() => {
    if (!selected) {
      setTextDraft("");
      setClassDraft("");
      setResponsiveClassDraft("");
      setStyleDrafts({});
      return;
    }
    setTextDraft(selected.directText);
    setClassDraft(selected.className);
    setResponsiveClassDraft("");
    setStyleDrafts({
      width: selected.inlineStyle.width ?? "",
      height: selected.inlineStyle.height ?? "",
      display: selected.inlineStyle.display ?? "",
      position: selected.inlineStyle.position ?? "",
      margin: selected.inlineStyle.margin ?? "",
      padding: selected.inlineStyle.padding ?? "",
      "flex-direction": selected.inlineStyle["flex-direction"] ?? "",
      "justify-content": selected.inlineStyle["justify-content"] ?? "",
      "align-items": selected.inlineStyle["align-items"] ?? "",
      gap: selected.inlineStyle.gap ?? "",
      "grid-template-columns": selected.inlineStyle["grid-template-columns"] ?? "",
      "font-size": selected.inlineStyle["font-size"] ?? "",
      "font-weight": selected.inlineStyle["font-weight"] ?? "",
      "line-height": selected.inlineStyle["line-height"] ?? "",
      "text-align": selected.inlineStyle["text-align"] ?? "",
      color: selected.inlineStyle.color ?? "",
      "background-color": selected.inlineStyle["background-color"] ?? "",
      border: selected.inlineStyle.border ?? "",
      "border-radius": selected.inlineStyle["border-radius"] ?? "",
      "box-shadow": selected.inlineStyle["box-shadow"] ?? "",
      opacity: selected.inlineStyle.opacity ?? "",
      visibility: selected.inlineStyle.visibility ?? "",
    });
  }, [selected]);

  if (!selected) {
    return (
      <div className="flex h-full flex-col items-center justify-center bg-slate-950 p-6 text-center text-slate-400">
        <p className="text-xs font-medium text-slate-200">No element selected</p>
        <p className="mt-1 text-[11px] text-slate-500">
          Switch to <strong>Visual Edit</strong> mode and click an element in the
          preview or choose one from the Component Tree.
        </p>
      </div>
    );
  }

  const isEditable = mapping?.status === "mapped" && mapping.node !== null;
  const canEditText =
    isEditable &&
    !mapping.node?.selfClosing &&
    !mapping.node?.hasElementChildren &&
    !mapping.node?.hasExpressionChildren;

  const updateStyleDraft = (prop: string, val: string) => {
    setStyleDrafts((prev) => ({ ...prev, [prop]: val }));
  };

  const commitStyle = (prop: string, val: string) => {
    if (!isEditable) return;
    if ((selected.inlineStyle[prop] ?? "") === val.trim()) return;
    void onApplyEdit(
      { kind: "setStyle", property: prop, value: val, viewport },
      `style:${selected.sourceLocator}:${prop}`
    );
  };

  return (
    <div
      aria-label="Visual properties inspector"
      className="flex h-full flex-col overflow-y-auto bg-slate-950 text-xs text-slate-200"
    >
      {/* Identity & Source Header */}
      <div className="border-b border-slate-800 bg-slate-900/70 px-3 py-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="rounded bg-indigo-500/20 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-indigo-200">
              &lt;{selected.tagName}&gt;
            </span>
            <span className="text-[10px] text-slate-400">
              {selected.semanticRole}
            </span>
            <span className="text-[10px] text-slate-500">
              {selected.rect.width}×{selected.rect.height}
            </span>
          </div>

          <div className="flex items-center gap-1">
            {selected.parentId && (
              <button
                type="button"
                onClick={() => onSelectElementId(selected.parentId!)}
                title="Select parent element"
                aria-label="Select parent element"
                className="rounded border border-slate-700 bg-slate-800 p-1 text-slate-300 hover:bg-slate-700"
              >
                <ArrowUp className="h-3 w-3" />
              </button>
            )}
            {selected.childIds.length > 0 && (
              <button
                type="button"
                onClick={() => onSelectElementId(selected.childIds[0]!)}
                title="Select first child element"
                aria-label="Select first child element"
                className="rounded border border-slate-700 bg-slate-800 p-1 text-slate-300 hover:bg-slate-700"
              >
                <ArrowDown className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>

        {/* Source Location */}
        {mapping?.locator ? (
          <div className="mt-1.5 flex items-center justify-between gap-2">
            <span className="truncate font-mono text-[10px] text-emerald-300">
              {mapping.locator.filePath}:{mapping.locator.line}:
              {mapping.locator.column}
            </span>
            {onJumpToSource && (
              <button
                type="button"
                onClick={() =>
                  onJumpToSource(mapping.locator!.filePath, mapping.locator!.line)
                }
                className="inline-flex shrink-0 items-center gap-1 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-200 hover:bg-slate-700"
              >
                <Code2 className="h-3 w-3 text-indigo-400" />
                Jump to Code
              </button>
            )}
          </div>
        ) : (
          <p className="mt-1 text-[10px] text-amber-300">
            No editable source mapping
          </p>
        )}
      </div>

      {/* Unmapped / Stale / Conflict Warning */}
      {!isEditable && (
        <div
          role="alert"
          className="m-2.5 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-[11px] text-amber-200"
        >
          <div className="flex items-start gap-1.5">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
            <div>
              <p className="font-semibold">
                {mapping?.status === "conflict"
                  ? "Concurrent Edit Detected"
                  : mapping?.status === "stale"
                    ? "Stale Source Mapping"
                    : "Element Not Editable Visually"}
              </p>
              <p className="mt-0.5 text-[10px] text-amber-200/90">
                {mapping?.reason ??
                  selected.unmappedReason ??
                  "Exact source mapping could not be verified, so mutations are disabled."}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Validation / Apply Error */}
      {editError && (
        <div
          role="alert"
          className="mx-2.5 mt-2 rounded-md border border-rose-500/40 bg-rose-500/10 p-2 text-[11px] text-rose-200"
        >
          {editError}
        </div>
      )}

      {/* Pending Diff Review Banner */}
      {pendingPlan && (
        <div className="mx-2.5 mt-2 rounded-md border border-indigo-500/40 bg-indigo-500/10 p-2 text-[11px]">
          <p className="font-medium text-indigo-200">{pendingPlan.summary}</p>
          <p className="mt-0.5 text-[10px] text-slate-300">
            +{pendingPlan.diff.linesAdded} / −{pendingPlan.diff.linesRemoved} lines
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => void onApplyPendingPlan()}
              className="inline-flex items-center gap-1 rounded bg-indigo-600 px-2 py-1 text-[10px] font-medium text-white hover:bg-indigo-500"
            >
              <Check className="h-3 w-3" />
              Apply Change
            </button>
            {onOpenDiffViewer && (
              <button
                type="button"
                onClick={() => onOpenDiffViewer(pendingPlan)}
                className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[10px] text-slate-200 hover:bg-slate-700"
              >
                <GitCompare className="h-3 w-3" />
                Inspect Diff
              </button>
            )}
            <button
              type="button"
              onClick={onDiscardPendingPlan}
              className="rounded border border-slate-700 px-2 py-1 text-[10px] text-slate-400 hover:text-slate-200"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Text Content */}
      <Section title="Text Content" defaultOpen>
        {canEditText ? (
          <div className="space-y-1.5">
            <textarea
              aria-label="Element text content"
              rows={2}
              value={textDraft}
              onChange={(e) => setTextDraft(e.target.value)}
              className="w-full rounded border border-slate-700 bg-slate-900 p-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
            />
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() =>
                  void onApplyEdit(
                    { kind: "setText", text: textDraft },
                    `text:${selected.sourceLocator}`
                  )
                }
                className="rounded bg-indigo-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-indigo-500"
              >
                Update Text
              </button>
              <button
                type="button"
                onClick={() => onPreviewEdit({ kind: "setText", text: textDraft })}
                className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-700"
              >
                Preview Diff
              </button>
            </div>
          </div>
        ) : (
          <p className="text-[11px] text-slate-500">
            {!isEditable
              ? "Disabled until element is mapped to source."
              : "Contains nested elements or dynamic expressions. Select a leaf text element or jump to code."}
          </p>
        )}
      </Section>

      {/* Classes & Responsive Viewport */}
      <Section title="Classes & Responsive" defaultOpen>
        <PropInput
          label="Class List (className / class)"
          value={classDraft}
          placeholder="e.g. px-4 py-2 rounded-lg"
          disabled={!isEditable}
          onChange={setClassDraft}
          onCommit={(val) => {
            if (!isEditable || val.trim() === selected.className.trim()) return;
            void onApplyEdit(
              { kind: "setClass", className: val, viewport },
              `class:${selected.sourceLocator}`
            );
          }}
        />
        {(viewport === "tablet" || viewport === "mobile") && isEditable && (
          <div className="rounded border border-slate-800 bg-slate-900/50 p-2">
            <p className="text-[10px] text-indigo-300">
              Responsive edit ({viewport === "tablet" ? "Tablet → md:" : "Mobile → base"})
            </p>
            <div className="mt-1 flex gap-1">
              <input
                type="text"
                value={responsiveClassDraft}
                onChange={(e) => setResponsiveClassDraft(e.target.value)}
                placeholder={viewport === "tablet" ? "e.g. grid-cols-2 p-6" : "e.g. flex-col p-3"}
                aria-label="Responsive viewport utility class"
                className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 font-mono text-[10px] text-slate-100"
              />
              <button
                type="button"
                disabled={!responsiveClassDraft.trim()}
                onClick={() => {
                  void onApplyEdit(
                    {
                      kind: "setClass",
                      className: `@viewport:${responsiveClassDraft.trim()}`,
                      viewport,
                    },
                    `resp:${selected.sourceLocator}:${viewport}`
                  );
                  setResponsiveClassDraft("");
                }}
                className="rounded bg-indigo-600 px-2 py-0.5 text-[10px] font-medium text-white disabled:opacity-40"
              >
                Add
              </button>
            </div>
          </div>
        )}
      </Section>

      {/* Layout & Size */}
      <Section title="Layout & Size" defaultOpen>
        <div className="grid grid-cols-2 gap-2">
          <PropInput
            label="Width"
            value={styleDrafts.width ?? ""}
            placeholder={selected.computedStyles.width}
            disabled={!isEditable}
            onChange={(v) => updateStyleDraft("width", v)}
            onCommit={(v) => commitStyle("width", v)}
          />
          <PropInput
            label="Height"
            value={styleDrafts.height ?? ""}
            placeholder={selected.computedStyles.height}
            disabled={!isEditable}
            onChange={(v) => updateStyleDraft("height", v)}
            onCommit={(v) => commitStyle("height", v)}
          />
          <PropInput
            label="Display"
            value={styleDrafts.display ?? ""}
            placeholder={selected.computedStyles.display}
            disabled={!isEditable}
            onChange={(v) => updateStyleDraft("display", v)}
            onCommit={(v) => commitStyle("display", v)}
          />
          <PropInput
            label="Position"
            value={styleDrafts.position ?? ""}
            placeholder={selected.computedStyles.position}
            disabled={!isEditable}
            onChange={(v) => updateStyleDraft("position", v)}
            onCommit={(v) => commitStyle("position", v)}
          />
        </div>
      </Section>

      {/* Spacing */}
      <Section title="Spacing (Margin & Padding)" defaultOpen>
        <div className="grid grid-cols-2 gap-2">
          <PropInput
            label="Margin"
            value={styleDrafts.margin ?? ""}
            placeholder={selected.computedStyles.marginTop}
            disabled={!isEditable}
            onChange={(v) => updateStyleDraft("margin", v)}
            onCommit={(v) => commitStyle("margin", v)}
          />
          <PropInput
            label="Padding"
            value={styleDrafts.padding ?? ""}
            placeholder={selected.computedStyles.paddingTop}
            disabled={!isEditable}
            onChange={(v) => updateStyleDraft("padding", v)}
            onCommit={(v) => commitStyle("padding", v)}
          />
        </div>
      </Section>

      {/* Flexbox & Grid */}
      <Section title="Flexbox & Grid" defaultOpen={false}>
        <div className="grid grid-cols-2 gap-2">
          <PropInput
            label="Flex Direction"
            value={styleDrafts["flex-direction"] ?? ""}
            placeholder={selected.computedStyles.flexDirection}
            disabled={!isEditable}
            onChange={(v) => updateStyleDraft("flex-direction", v)}
            onCommit={(v) => commitStyle("flex-direction", v)}
          />
          <PropInput
            label="Justify Content"
            value={styleDrafts["justify-content"] ?? ""}
            placeholder={selected.computedStyles.justifyContent}
            disabled={!isEditable}
            onChange={(v) => updateStyleDraft("justify-content", v)}
            onCommit={(v) => commitStyle("justify-content", v)}
          />
          <PropInput
            label="Align Items"
            value={styleDrafts["align-items"] ?? ""}
            placeholder={selected.computedStyles.alignItems}
            disabled={!isEditable}
            onChange={(v) => updateStyleDraft("align-items", v)}
            onCommit={(v) => commitStyle("align-items", v)}
          />
          <PropInput
            label="Gap"
            value={styleDrafts.gap ?? ""}
            placeholder={selected.computedStyles.gap}
            disabled={!isEditable}
            onChange={(v) => updateStyleDraft("gap", v)}
            onCommit={(v) => commitStyle("gap", v)}
          />
        </div>
        <PropInput
          label="Grid Template Columns"
          value={styleDrafts["grid-template-columns"] ?? ""}
          placeholder={selected.computedStyles.gridTemplateColumns}
          disabled={!isEditable}
          onChange={(v) => updateStyleDraft("grid-template-columns", v)}
          onCommit={(v) => commitStyle("grid-template-columns", v)}
        />
      </Section>

      {/* Typography */}
      <Section title="Typography" defaultOpen={false}>
        <div className="grid grid-cols-2 gap-2">
          <PropInput
            label="Font Size"
            value={styleDrafts["font-size"] ?? ""}
            placeholder={selected.computedStyles.fontSize}
            disabled={!isEditable}
            onChange={(v) => updateStyleDraft("font-size", v)}
            onCommit={(v) => commitStyle("font-size", v)}
          />
          <PropInput
            label="Font Weight"
            value={styleDrafts["font-weight"] ?? ""}
            placeholder={selected.computedStyles.fontWeight}
            disabled={!isEditable}
            onChange={(v) => updateStyleDraft("font-weight", v)}
            onCommit={(v) => commitStyle("font-weight", v)}
          />
          <PropInput
            label="Line Height"
            value={styleDrafts["line-height"] ?? ""}
            placeholder={selected.computedStyles.lineHeight}
            disabled={!isEditable}
            onChange={(v) => updateStyleDraft("line-height", v)}
            onCommit={(v) => commitStyle("line-height", v)}
          />
          <PropInput
            label="Text Align"
            value={styleDrafts["text-align"] ?? ""}
            placeholder={selected.computedStyles.textAlign}
            disabled={!isEditable}
            onChange={(v) => updateStyleDraft("text-align", v)}
            onCommit={(v) => commitStyle("text-align", v)}
          />
        </div>
      </Section>

      {/* Color & Background */}
      <Section title="Color & Background" defaultOpen>
        <div className="grid grid-cols-2 gap-2">
          <PropInput
            label="Text Color"
            value={styleDrafts.color ?? ""}
            placeholder={selected.computedStyles.color}
            disabled={!isEditable}
            onChange={(v) => updateStyleDraft("color", v)}
            onCommit={(v) => commitStyle("color", v)}
          />
          <PropInput
            label="Background Color"
            value={styleDrafts["background-color"] ?? ""}
            placeholder={selected.computedStyles.backgroundColor}
            disabled={!isEditable}
            onChange={(v) => updateStyleDraft("background-color", v)}
            onCommit={(v) => commitStyle("background-color", v)}
          />
        </div>
      </Section>

      {/* Border, Radius & Shadow */}
      <Section title="Border, Radius & Shadow" defaultOpen={false}>
        <PropInput
          label="Border"
          value={styleDrafts.border ?? ""}
          placeholder={selected.computedStyles.border}
          disabled={!isEditable}
          onChange={(v) => updateStyleDraft("border", v)}
          onCommit={(v) => commitStyle("border", v)}
        />
        <div className="grid grid-cols-2 gap-2">
          <PropInput
            label="Border Radius"
            value={styleDrafts["border-radius"] ?? ""}
            placeholder={selected.computedStyles.borderRadius}
            disabled={!isEditable}
            onChange={(v) => updateStyleDraft("border-radius", v)}
            onCommit={(v) => commitStyle("border-radius", v)}
          />
          <PropInput
            label="Opacity"
            value={styleDrafts.opacity ?? ""}
            placeholder={selected.computedStyles.opacity}
            disabled={!isEditable}
            onChange={(v) => updateStyleDraft("opacity", v)}
            onCommit={(v) => commitStyle("opacity", v)}
          />
        </div>
        <PropInput
          label="Box Shadow"
          value={styleDrafts["box-shadow"] ?? ""}
          placeholder={selected.computedStyles.boxShadow}
          disabled={!isEditable}
          onChange={(v) => updateStyleDraft("box-shadow", v)}
          onCommit={(v) => commitStyle("box-shadow", v)}
        />
        <PropInput
          label="Visibility"
          value={styleDrafts.visibility ?? ""}
          placeholder={selected.computedStyles.visibility}
          disabled={!isEditable}
          onChange={(v) => updateStyleDraft("visibility", v)}
          onCommit={(v) => commitStyle("visibility", v)}
        />
      </Section>

      {/* Structure: Insert & Delete */}
      <Section title="Structure (Insert / Delete)" defaultOpen={false}>
        <div className="space-y-1.5">
          <div className="grid grid-cols-2 gap-1.5">
            <select
              aria-label="Element tag to insert"
              value={insertTag}
              disabled={!isEditable}
              onChange={(e) => setInsertTag(e.target.value as AllowedInsertTag)}
              className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 disabled:opacity-40"
            >
              {INSERT_TAG_OPTIONS.map((tag) => (
                <option key={tag} value={tag}>
                  &lt;{tag}&gt;
                </option>
              ))}
            </select>
            <select
              aria-label="Insert position"
              value={insertPos}
              disabled={!isEditable}
              onChange={(e) =>
                setInsertPos(e.target.value as "inside" | "after" | "before")
              }
              className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 disabled:opacity-40"
            >
              <option value="inside">Inside</option>
              <option value="after">After</option>
              <option value="before">Before</option>
            </select>
          </div>

          <input
            type="text"
            value={insertText}
            disabled={!isEditable}
            onChange={(e) => setInsertText(e.target.value)}
            placeholder="Optional text content..."
            aria-label="New element text"
            className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-100 placeholder-slate-500 disabled:opacity-40"
          />

          <div className="flex items-center justify-between gap-2 pt-1">
            <button
              type="button"
              disabled={!isEditable}
              onClick={() => {
                onPreviewEdit({
                  kind: "insertElement",
                  position: insertPos,
                  tagName: insertTag,
                  text: insertText.trim() || undefined,
                });
              }}
              className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-emerald-500 disabled:opacity-40"
            >
              <Plus className="h-3 w-3" />
              Insert Element
            </button>

            <button
              type="button"
              disabled={!isEditable}
              onClick={() => onPreviewEdit({ kind: "deleteElement" })}
              className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/15 px-2 py-1 text-[11px] font-medium text-rose-200 hover:bg-rose-500/25 disabled:opacity-40"
            >
              <Trash2 className="h-3 w-3" />
              Delete
            </button>
          </div>
        </div>
      </Section>
    </div>
  );
}
