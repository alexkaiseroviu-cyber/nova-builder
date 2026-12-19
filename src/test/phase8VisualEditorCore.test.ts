import { describe, expect, it } from "vitest";
import {
  createInitialVisualHistoryState,
  planRevertVisualTransaction,
  planVisualRedo,
  planVisualUndo,
  recordVisualTransaction,
} from "../core/visual-editor/historyManager";
import {
  buildVisualEditorBridgeScript,
  validatePreviewVisualMessage,
} from "../core/visual-editor/previewBridge";
import {
  computeContentHash,
  parseAndValidateSourceLocator,
  sanitizeClassName,
  sanitizeCssValue,
  validateInsertTag,
} from "../core/visual-editor/sanitizers";
import { planVisualEdit } from "../core/visual-editor/sourceEditEngine";
import { instrumentSourceForPreview } from "../core/visual-editor/sourceInstrumentation";
import { resolveSourceMapping } from "../core/visual-editor/sourceMapper";
import { parseSourceElements } from "../core/visual-editor/sourceParser";

const SAMPLE_TSX = [
  'import { useState } from "react";',
  "",
  "export function App() {",
  '  const [count, setCount] = useState<number>(0);',
  "  return (",
  '    <main className="p-4">',
  '      <h1 className="text-2xl">Hello Nova</h1>',
  '      <p style={{ color: "#111", padding: "8px" }}>Welcome</p>',
  '      <div className="box"><span>Count: {count}</span></div>',
  '      <Card title="Demo" />',
  "    </main>",
  "  );",
  "}",
].join("\n");

const SAMPLE_HTML = [
  "<!doctype html>",
  "<html>",
  "  <head><title>Demo</title><script>console.log(1)</script></head>",
  "  <body>",
  '    <section class="hero">',
  '      <h1 style="color: #222; padding: 12px">Landing</h1>',
  "      <p>Subtitle</p>",
  "    </section>",
  "  </body>",
  "</html>",
].join("\n");

describe("Phase 8 — Source Parser & Preview Instrumentation", () => {
  it("parses TSX elements accurately without confusing TypeScript generics", () => {
    const nodes = parseSourceElements(SAMPLE_TSX, "jsx");
    const tags = nodes.map((n) => n.tagName);
    expect(tags).toEqual(["main", "h1", "p", "div", "span", "Card"]);

    const h1 = nodes.find((n) => n.tagName === "h1");
    expect(h1?.line).toBe(7);
    expect(h1?.column).toBe(7);
    expect(h1?.directText).toBe("Hello Nova");
    expect(h1?.hasElementChildren).toBe(false);
    expect(h1?.hasExpressionChildren).toBe(false);

    const span = nodes.find((n) => n.tagName === "span");
    expect(span?.hasExpressionChildren).toBe(true);
  });

  it("instruments intrinsic JSX and HTML elements with data-nova-source without mutating originals", () => {
    const instrumentedJsx = instrumentSourceForPreview("src/App.tsx", SAMPLE_TSX);
    expect(instrumentedJsx).toContain('data-nova-source="src/App.tsx:6:5"');
    expect(instrumentedJsx).toContain('data-nova-source="src/App.tsx:7:7"');
    // Capitalized React components are not instrumented to avoid prop warnings
    expect(instrumentedJsx).not.toContain('data-nova-tag="Card"');
    // Original string untouched
    expect(SAMPLE_TSX).not.toContain("data-nova-source");

    const instrumentedHtml = instrumentSourceForPreview("index.html", SAMPLE_HTML);
    expect(instrumentedHtml).toContain('data-nova-source="index.html:5:5"');
    expect(instrumentedHtml).toContain('data-nova-source="index.html:6:7"');
    // <script>, <head>, <title> are never instrumented
    expect(instrumentedHtml).not.toContain('data-nova-tag="script"');
    expect(instrumentedHtml).not.toContain('data-nova-tag="head"');
  });
});

describe("Phase 8 — Source Mapping, Stale Detection & Concurrent Edit Conflicts", () => {
  it("resolves exact locators and detects stale mappings and concurrent conflicts", () => {
    const files = [{ path: "src/App.tsx", content: SAMPLE_TSX }];
    const hash = computeContentHash(SAMPLE_TSX);

    const mapped = resolveSourceMapping({
      locatorRaw: "src/App.tsx:7:7",
      expectedTagName: "h1",
      files,
      expectedFileHash: hash,
    });
    expect(mapped.status).toBe("mapped");
    expect(mapped.node?.tagName).toBe("h1");

    // Stale tag mismatch
    const staleTag = resolveSourceMapping({
      locatorRaw: "src/App.tsx:7:7",
      expectedTagName: "button",
      files,
    });
    expect(staleTag.status).toBe("stale");

    // Concurrent edit conflict
    const modifiedFiles = [
      { path: "src/App.tsx", content: SAMPLE_TSX.replace("Hello Nova", "AI Changed") },
    ];
    const conflict = resolveSourceMapping({
      locatorRaw: "src/App.tsx:7:7",
      expectedTagName: "h1",
      files: modifiedFiles,
      expectedFileHash: hash,
    });
    expect(conflict.status).toBe("conflict");
    expect(conflict.reason).toContain("modified by code or AI edits");
  });
});

describe("Phase 8 — Source-Canonical Edit Engine (Text, Styles, Classes, Responsive, Insert, Delete)", () => {
  it("updates leaf text safely and blocks overwriting elements with child elements or expressions", () => {
    const files = [{ path: "src/App.tsx", content: SAMPLE_TSX }];

    const ok = planVisualEdit({
      locatorRaw: "src/App.tsx:7:7",
      expectedTagName: "h1",
      operation: { kind: "setText", text: "Updated Title" },
      files,
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.plan.updatedContent).toContain(">Updated Title</h1>");
      expect(ok.plan.diff.linesAdded).toBeGreaterThan(0);
    }

    // Refuse overwriting <main> (has child elements)
    const blockedParent = planVisualEdit({
      locatorRaw: "src/App.tsx:6:5",
      expectedTagName: "main",
      operation: { kind: "setText", text: "Clobber" },
      files,
    });
    expect(blockedParent.ok).toBe(false);

    // Refuse overwriting <span>Count: {count}</span> (has expression child)
    const blockedExpr = planVisualEdit({
      locatorRaw: "src/App.tsx:9:28",
      expectedTagName: "span",
      operation: { kind: "setText", text: "Static" },
      files,
    });
    expect(blockedExpr.ok).toBe(false);
  });

  it("updates JSX inline styles and HTML style attributes cleanly", () => {
    const tsxFiles = [{ path: "src/App.tsx", content: SAMPLE_TSX }];
    const stylePlan = planVisualEdit({
      locatorRaw: "src/App.tsx:8:7",
      expectedTagName: "p",
      operation: { kind: "setStyle", property: "background-color", value: "#f8fafc" },
      files: tsxFiles,
    });
    expect(stylePlan.ok).toBe(true);
    if (stylePlan.ok) {
      expect(stylePlan.plan.updatedContent).toContain('backgroundColor: "#f8fafc"');
      expect(stylePlan.plan.updatedContent).toContain('color: "#111"');
      expect(stylePlan.plan.updatedContent).toContain('padding: "8px"');
    }

    const htmlFiles = [{ path: "index.html", content: SAMPLE_HTML }];
    const htmlStyle = planVisualEdit({
      locatorRaw: "index.html:6:7",
      expectedTagName: "h1",
      operation: { kind: "setStyle", property: "padding", value: "24px" },
      files: htmlFiles,
    });
    expect(htmlStyle.ok).toBe(true);
    if (htmlStyle.ok) {
      expect(htmlStyle.plan.updatedContent).toContain('style="color: #222; padding: 24px"');
    }
  });

  it("updates className and supports viewport-scoped responsive class edits", () => {
    const files = [{ path: "src/App.tsx", content: SAMPLE_TSX }];
    const tabletResp = planVisualEdit({
      locatorRaw: "src/App.tsx:6:5",
      expectedTagName: "main",
      operation: { kind: "setClass", className: "@viewport:grid-cols-2 p-8", viewport: "tablet" },
      files,
      viewport: "tablet",
    });
    expect(tabletResp.ok).toBe(true);
    if (tabletResp.ok) {
      expect(tabletResp.plan.updatedContent).toContain('className="p-4 md:grid-cols-2 md:p-8"');
    }
  });

  it("inserts allowed elements and deletes elements with reviewable diffs", () => {
    const files = [{ path: "src/App.tsx", content: SAMPLE_TSX }];

    const inserted = planVisualEdit({
      locatorRaw: "src/App.tsx:7:7",
      expectedTagName: "h1",
      operation: {
        kind: "insertElement",
        position: "after",
        tagName: "button",
        text: "Get Started",
        className: "px-4 py-2",
      },
      files,
    });
    expect(inserted.ok).toBe(true);
    if (inserted.ok) {
      expect(inserted.plan.updatedContent).toContain('<button className="px-4 py-2">Get Started</button>');
    }

    const deleted = planVisualEdit({
      locatorRaw: "src/App.tsx:8:7",
      expectedTagName: "p",
      operation: { kind: "deleteElement" },
      files,
    });
    expect(deleted.ok).toBe(true);
    if (deleted.ok) {
      expect(deleted.plan.updatedContent).not.toContain("Welcome");
      expect(deleted.plan.diff.linesRemoved).toBe(1);
    }
  });
});

describe("Phase 8 — Undo, Redo, Grouped Transactions & Conflict Safety", () => {
  it("groups rapid edits with same groupKey, supports undo/redo, and blocks conflicting undo", () => {
    const before = SAMPLE_TSX;
    const mid = SAMPLE_TSX.replace("Hello Nova", "Hello");
    const after = SAMPLE_TSX.replace("Hello Nova", "Hello World");
    const t0 = new Date("2026-12-19T12:00:00.000Z").toISOString();
    const t1 = new Date("2026-12-19T12:00:00.500Z").toISOString();

    let state = createInitialVisualHistoryState();
    state = recordVisualTransaction(state, {
      id: "tx-1",
      groupKey: "text:src/App.tsx:7:7",
      timestamp: t0,
      summary: "Edit 1",
      filePath: "src/App.tsx",
      beforeContent: before,
      afterContent: mid,
      beforeHash: computeContentHash(before),
      afterHash: computeContentHash(mid),
      operations: [{ kind: "setText", text: "Hello" }],
      viewport: "desktop",
    });
    state = recordVisualTransaction(state, {
      id: "tx-2",
      groupKey: "text:src/App.tsx:7:7",
      timestamp: t1,
      summary: "Edit 2",
      filePath: "src/App.tsx",
      beforeContent: mid,
      afterContent: after,
      beforeHash: computeContentHash(mid),
      afterHash: computeContentHash(after),
      operations: [{ kind: "setText", text: "Hello World" }],
      viewport: "desktop",
    });

    // Grouped into 1 logical transaction
    expect(state.undoStack).toHaveLength(1);
    expect(state.undoStack[0]?.beforeContent).toBe(before);
    expect(state.undoStack[0]?.afterContent).toBe(after);

    // Undo succeeds when file matches afterHash
    const undoRes = planVisualUndo(state, [{ path: "src/App.tsx", content: after }]);
    expect(undoRes.ok).toBe(true);
    if (undoRes.ok) {
      expect(undoRes.nextContent).toBe(before);
      const redoRes = planVisualRedo(undoRes.nextState, [{ path: "src/App.tsx", content: before }]);
      expect(redoRes.ok).toBe(true);
      if (redoRes.ok) {
        expect(redoRes.nextContent).toBe(after);
      }
    }

    // Undo is blocked if AI or manual code edited the file after the visual edit
    const conflictUndo = planVisualUndo(state, [
      { path: "src/App.tsx", content: after + "\n// manual edit" },
    ]);
    expect(conflictUndo.ok).toBe(false);
    if (!conflictUndo.ok) {
      expect(conflictUndo.conflict).toBe(true);
    }

    // Revert specific transaction
    const revertRes = planRevertVisualTransaction(state, state.undoStack[0]!.id, [
      { path: "src/App.tsx", content: after },
    ]);
    expect(revertRes.ok).toBe(true);
  });
});

describe("Phase 8 — Security Validation & Preview Bridge Isolation", () => {
  it("blocks malicious CSS, XSS tags, event handlers, and path traversal locators", () => {
    expect(sanitizeCssValue("background-color", "expression(alert(1))").valid).toBe(false);
    expect(sanitizeCssValue("background", "url(javascript:alert(1))").valid).toBe(false);
    expect(sanitizeCssValue("color", "red; } </style><script>alert(1)</script>").valid).toBe(false);
    expect(sanitizeCssValue("behavior", "url(evil.htc)").valid).toBe(false);

    expect(sanitizeClassName('p-4" onclick="alert(1)').valid).toBe(false);
    expect(sanitizeClassName("javascript:alert(1)").valid).toBe(false);

    expect(validateInsertTag("script").valid).toBe(false);
    expect(validateInsertTag("iframe").valid).toBe(false);
    expect(validateInsertTag("object").valid).toBe(false);
    expect(validateInsertTag("svg").valid).toBe(false);
    expect(validateInsertTag("button").valid).toBe(true);

    expect(parseAndValidateSourceLocator("../secret.tsx:1:1").valid).toBe(false);
    expect(parseAndValidateSourceLocator("/etc/passwd:1:1").valid).toBe(false);
    expect(parseAndValidateSourceLocator("src/App.tsx\0:1:1").valid).toBe(false);

    // Escapes XSS text payloads safely in JSX
    const files = [{ path: "src/App.tsx", content: SAMPLE_TSX }];
    const xssText = planVisualEdit({
      locatorRaw: "src/App.tsx:7:7",
      expectedTagName: "h1",
      operation: { kind: "setText", text: "<script>alert(1)</script>{evil()}" },
      files,
    });
    expect(xssText.ok).toBe(true);
    if (xssText.ok) {
      expect(xssText.plan.updatedContent).not.toContain("<script>");
      expect(xssText.plan.updatedContent).not.toContain("{evil()}");
      expect(xssText.plan.updatedContent).toContain("&lt;script&gt;");
    }
  });

  it("enforces origin & token authentication on preview bridge messages and uses zero eval/remote scripts", () => {
    const valid = validatePreviewVisualMessage(
      "http://127.0.0.1:4100",
      "http://127.0.0.1:4100",
      "secret-token",
      { type: "nova:visual-escape", token: "secret-token" }
    );
    expect(valid?.type).toBe("nova:visual-escape");

    // Wrong origin rejected
    expect(
      validatePreviewVisualMessage(
        "https://evil.example",
        "http://127.0.0.1:4100",
        "secret-token",
        { type: "nova:visual-escape", token: "secret-token" }
      )
    ).toBeNull();

    // Wrong token rejected
    expect(
      validatePreviewVisualMessage(
        "http://127.0.0.1:4100",
        "http://127.0.0.1:4100",
        "secret-token",
        { type: "nova:visual-escape", token: "wrong-token" }
      )
    ).toBeNull();

    const script = buildVisualEditorBridgeScript("tok-123");
    expect(script).toContain('data-nova-visual-bridge="true"');
    expect(script).not.toMatch(/\beval\s*\(/);
    expect(script).not.toContain("https://");
    expect(script).not.toContain("http://");
  });
});
