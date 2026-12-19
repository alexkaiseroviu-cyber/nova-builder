import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from "@codemirror/commands";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import {
  HighlightStyle,
  bracketMatching,
  indentOnInput,
  syntaxHighlighting,
} from "@codemirror/language";
import {
  highlightSelectionMatches,
  search,
  searchKeymap,
} from "@codemirror/search";
import type { Extension } from "@codemirror/state";
import {
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";

const novaHighlightStyle = HighlightStyle.define([
  { tag: [tags.keyword, tags.controlKeyword, tags.operatorKeyword], color: "#c084fc" },
  { tag: [tags.string, tags.special(tags.string)], color: "#6ee7b7" },
  { tag: [tags.number, tags.bool, tags.null], color: "#fbbf24" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: "#64748b", fontStyle: "italic" },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: "#60a5fa" },
  { tag: [tags.typeName, tags.className, tags.namespace], color: "#38bdf8" },
  { tag: [tags.propertyName, tags.attributeName], color: "#93c5fd" },
  { tag: [tags.tagName], color: "#f472b6" },
  { tag: [tags.punctuation, tags.bracket], color: "#94a3b8" },
  { tag: [tags.operator], color: "#a5b4fc" },
  { tag: [tags.heading], color: "#e2e8f0", fontWeight: "700" },
]);

export function buildLanguageExtension(language: string): Extension {
  switch (language.toLowerCase()) {
    case "tsx":
      return javascript({ typescript: true, jsx: true });
    case "typescript":
      return javascript({ typescript: true, jsx: false });
    case "jsx":
      return javascript({ typescript: false, jsx: true });
    case "javascript":
      return javascript({ typescript: false, jsx: false });
    case "json":
      return json();
    case "html":
      return html();
    case "css":
      return css();
    case "markdown":
      return markdown();
    default:
      return [];
  }
}

export function buildNovaEditorTheme(fontSize: number): Extension {
  return EditorView.theme(
    {
      "&": {
        height: "100%",
        backgroundColor: "#020617",
        color: "#e2e8f0",
        fontSize: `${fontSize}px`,
        fontFamily:
          '"JetBrains Mono", "Fira Code", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      },
      ".cm-scroller": {
        overflow: "auto",
        lineHeight: "1.6",
      },
      ".cm-content": {
        padding: "12px 0",
        caretColor: "#818cf8",
      },
      ".cm-gutters": {
        backgroundColor: "#0f172a",
        color: "#64748b",
        borderRight: "1px solid #1e293b",
        minWidth: "46px",
      },
      ".cm-activeLineGutter": {
        backgroundColor: "#1e293b",
        color: "#cbd5e1",
      },
      ".cm-activeLine": {
        backgroundColor: "rgba(30, 41, 59, 0.45)",
      },
      ".cm-selectionBackground, ::selection": {
        backgroundColor: "rgba(99, 102, 241, 0.35) !important",
      },
      ".cm-cursor": {
        borderLeftColor: "#818cf8",
        borderLeftWidth: "2px",
      },
      ".cm-matchingBracket": {
        backgroundColor: "rgba(99, 102, 241, 0.25)",
        outline: "1px solid rgba(129, 140, 248, 0.6)",
      },
      ".cm-panels": {
        backgroundColor: "#0f172a",
        color: "#e2e8f0",
        borderTop: "1px solid #1e293b",
      },
      ".cm-searchMatch": {
        backgroundColor: "rgba(251, 191, 36, 0.25)",
        outline: "1px solid rgba(251, 191, 36, 0.5)",
      },
      ".cm-searchMatch.cm-searchMatch-selected": {
        backgroundColor: "rgba(99, 102, 241, 0.45)",
      },
    },
    { dark: true }
  );
}

export function buildNovaEditorExtensions(options: {
  language: string;
  fontSize: number;
  filePath: string;
  onSave?: () => void;
}): Extension[] {
  return [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightActiveLine(),
    history(),
    drawSelection(),
    indentOnInput(),
    bracketMatching(),
    search({ top: true }),
    highlightSelectionMatches(),
    syntaxHighlighting(novaHighlightStyle),
    buildNovaEditorTheme(options.fontSize),
    buildLanguageExtension(options.language),
    EditorView.contentAttributes.of({
      "aria-label": `Editor for ${options.filePath}`,
    }),
    keymap.of([
      {
        key: "Mod-s",
        run: () => {
          options.onSave?.();
          return true;
        },
      },
      ...defaultKeymap,
      ...historyKeymap,
      ...searchKeymap,
      indentWithTab,
    ]),
  ];
}
