import { useEffect, useRef } from "react";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { buildNovaEditorExtensions } from "../../core/filesystem/codeMirrorSetup";

export interface CursorPosition {
  line: number;
  column: number;
}

export interface JumpToLineTarget {
  line: number;
  token: number;
}

interface CodeMirrorSurfaceProps {
  filePath: string;
  language: string;
  value: string;
  fontSize: number;
  jumpToLine?: JumpToLineTarget | null;
  onChange: (nextValue: string) => void;
  onSave: () => void;
  onCursorChange?: (pos: CursorPosition) => void;
}

function isJsdomEnvironment(): boolean {
  return (
    typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent)
  );
}

function computeLineAndCol(text: string, offset: number): CursorPosition {
  const clamped = Math.max(0, Math.min(offset, text.length));
  const prefix = text.slice(0, clamped);
  const lines = prefix.split("\n");
  return {
    line: lines.length,
    column: (lines[lines.length - 1]?.length ?? 0) + 1,
  };
}

export function CodeMirrorSurface({
  filePath,
  language,
  value,
  fontSize,
  jumpToLine,
  onChange,
  onSave,
  onCursorChange,
}: CodeMirrorSurfaceProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const onCursorChangeRef = useRef(onCursorChange);
  const isExternalSyncRef = useRef(false);

  onChangeRef.current = onChange;
  onSaveRef.current = onSave;
  onCursorChangeRef.current = onCursorChange;

  const useFallbackTextarea = isJsdomEnvironment();

  useEffect(() => {
    if (useFallbackTextarea) return;
    const parent = containerRef.current;
    if (!parent) return;

    const updateListener = EditorView.updateListener.of((update) => {
      if (update.docChanged && !isExternalSyncRef.current) {
        onChangeRef.current(update.state.doc.toString());
      }
      if (update.selectionSet || update.docChanged) {
        const head = update.state.selection.main.head;
        const lineInfo = update.state.doc.lineAt(head);
        onCursorChangeRef.current?.({
          line: lineInfo.number,
          column: head - lineInfo.from + 1,
        });
      }
    });

    const state = EditorState.create({
      doc: value,
      extensions: [
        ...buildNovaEditorExtensions({
          language,
          fontSize,
          filePath,
          onSave: () => onSaveRef.current(),
        }),
        updateListener,
      ],
    });

    const view = new EditorView({ state, parent });
    viewRef.current = view;
    onCursorChangeRef.current?.({ line: 1, column: 1 });

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePath, language, fontSize, useFallbackTextarea]);

  useEffect(() => {
    if (useFallbackTextarea) return;
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== value) {
      isExternalSyncRef.current = true;
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      });
      isExternalSyncRef.current = false;
    }
  }, [value, useFallbackTextarea]);

  useEffect(() => {
    if (!jumpToLine) return;
    if (useFallbackTextarea) {
      const el = textareaRef.current;
      if (!el) return;
      const lines = value.split("\n");
      const targetLine = Math.max(1, Math.min(jumpToLine.line, lines.length));
      let offset = 0;
      for (let i = 0; i < targetLine - 1; i += 1) {
        offset += (lines[i]?.length ?? 0) + 1;
      }
      el.focus();
      el.setSelectionRange(offset, offset);
      onCursorChangeRef.current?.({ line: targetLine, column: 1 });
      return;
    }

    const view = viewRef.current;
    if (!view) return;
    const clampedLine = Math.max(
      1,
      Math.min(jumpToLine.line, view.state.doc.lines)
    );
    const lineInfo = view.state.doc.line(clampedLine);
    view.dispatch({
      selection: { anchor: lineInfo.from },
      effects: EditorView.scrollIntoView(lineInfo.from, { y: "center" }),
    });
    view.focus();
    onCursorChangeRef.current?.({ line: clampedLine, column: 1 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpToLine, useFallbackTextarea]);

  if (useFallbackTextarea) {
    const lineCount = Math.max(1, value.split("\n").length);
    return (
      <div className="relative flex flex-1 overflow-hidden">
        <div
          aria-hidden="true"
          style={{ fontSize: `${fontSize}px` }}
          className="select-none overflow-hidden border-r border-slate-800 bg-slate-900/50 px-3 py-3 text-right font-mono leading-relaxed text-slate-600"
        >
          {Array.from({ length: lineCount }, (_, index) => (
            <div key={index + 1}>{index + 1}</div>
          ))}
        </div>
        <textarea
          ref={textareaRef}
          aria-label={`Editor for ${filePath}`}
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
            onCursorChange?.(
              computeLineAndCol(e.target.value, e.target.selectionStart ?? 0)
            );
          }}
          onSelect={(e) => {
            const target = e.currentTarget;
            onCursorChange?.(
              computeLineAndCol(target.value, target.selectionStart ?? 0)
            );
          }}
          spellCheck={false}
          style={{ fontSize: `${fontSize}px` }}
          className="code-surface h-full w-full flex-1 resize-none bg-slate-950 p-3 font-mono leading-relaxed text-slate-100 focus:outline-none"
        />
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      data-testid="codemirror-surface"
      className="h-full min-h-0 flex-1 overflow-hidden bg-slate-950"
    />
  );
}
