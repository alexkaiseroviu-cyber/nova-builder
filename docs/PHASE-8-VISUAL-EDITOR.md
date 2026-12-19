# NOVA BUILDER — Phase 8: Visual Editor & Bidirectional Source-Canonical Editing

## Overview

Phase 8 evolves NOVA BUILDER from an AI-assisted code editor into an integrated application-building environment where users can run an application locally, inspect its rendered component hierarchy visually, edit text, styles, classes, layout, and structure directly, review exact line-level source diffs, and continue editing through CodeMirror or the AI Builder without state drift.

**Authoritative Source Principle:** Project source files remain the single source of truth. There is no parallel canvas JSON representation — every visual edit resolves a rendered element back to its exact source location, validates and sanitizes the edit, generates a reviewable diff, applies atomically via `ProjectService.updateFile`, and triggers live preview reload.

## Architecture

### Core Visual Editor Modules (`src/core/visual-editor/`)
- **`contracts.ts`**: Strongly typed contracts for source locators, parsed AST elements, mapping results, visual tree nodes, computed styles, selected elements, visual edit operations, edit plans/diffs, transactions, and authenticated `postMessage` protocols.
- **`sourceParser.ts`**: Zero-dependency, deterministic JSX/TSX and HTML element parser shared between the browser workspace and Node.js preview worker. Distinguishes TypeScript generics from JSX tags, skips comments/strings/template literals, tracks exact byte offsets and 1-based line/column spans, attributes, child elements, and JSX expressions.
- **`sourceInstrumentation.ts`**: Dev-preview-only instrumentation injecting `data-nova-source="relative/path.tsx:line:col"` and `data-nova-tag="tagName"` into intrinsic JSX/HTML elements at preview-bundle/serve time **without mutating user source files**. Never invoked by production builds or portable ZIP exports.
- **`sourceMapper.ts`**: Resolves `data-nova-source` locators against current authoritative project files, enforces canonical path validation (`validateRelativeFilePath`), verifies element tags, detects stale mappings, and checks deterministic 64-bit FNV-1a file hashes (`computeContentHash`) to catch concurrent manual code or AI edits.
- **`sanitizers.ts`**: Strict allowlists and sanitizers:
  - CSS property allowlist (`ALLOWED_CSS_PROPERTIES`) and value sanitizer blocking `expression(`, `javascript:`, `vbscript:`, `data:text/html`, `@import`, `</style`, `behavior:`, `-moz-binding`, semicolons, braces, quotes, and backslashes.
  - Class name sanitizer blocking quotes, tags, braces, `javascript:`, and inline event handlers while permitting standard Tailwind/responsive tokens (`md:`, `lg:`, `w-1/2`, `bg-[#fff]`).
  - Safe JSX/HTML text escaping (`<`, `>`, `&`, `{`, `}`).
  - Safe element insertion allowlist (`div`, `section`, `article`, `header`, `footer`, `main`, `nav`, `p`, `h1`–`h3`, `span`, `button`, `a`, `img`, `ul`, `li` — never `script`, `iframe`, `object`, `embed`, `svg`, `style`, `link`, `meta`).
- **`sourceEditEngine.ts`**: Structured edit pipeline supporting `setText`, `setStyle`, `setStyles`, `setClass` (including viewport-scoped responsive `md:` / mobile base helpers), `insertElement` (`inside` / `before` / `after`), and `deleteElement`, producing line-level diffs via `src/core/filesystem/diff.ts`. Refuses unsafe overwrites (e.g., overwriting text on elements with nested child elements or `{expression}` children, or overwriting dynamic JSX `style={expr}` / `className={expr}`).
- **`historyManager.ts`**: Logical grouped edit transactions, undo/redo stacks, dirty state tracking, revert-selected-transaction, and hash-verified conflict blocking so undo/redo never silently clobbers newer code or AI generation changes.
- **`previewBridge.ts`**: Origin- and runtime-token-verified `postMessage` validator and self-contained, zero-remote-script, zero-`eval` dev preview bridge script.

### Dev-Only Preview Worker Integration (`gateway/runtime/previewWorker.ts`)
- Adds an esbuild `onLoad` plugin (`nova-source-instrument`) strictly for project `.tsx`/`.jsx` files inside `workspaceRoot` (excluding `node_modules`).
- Instruments served `index.html` responses and appends `buildVisualEditorBridgeScript(runtimeToken)` alongside the existing runtime diagnostics/HMR bridge.
- Production builds (`gateway/build/buildWorker.ts`) and portable ZIP exports (`gateway/export/projectExporter.ts`) remain completely uninstrumented (verified by automated isolation tests).

### Workspace UI (`src/components/visual-editor/`, `LivePreviewPanel.tsx`, `WorkspaceView.tsx`)
- **`VisualEditorToolbar.tsx`**: Preview vs. Visual Edit mode toggle, Undo/Redo with counts & `Ctrl/Cmd+Z` / `Ctrl/Cmd+Shift+Z` / `Escape` shortcuts, Diff inspection, Revert, History drawer, and active responsive viewport badge.
- **`VisualComponentTree.tsx`**: Parent/child rendered hierarchy with expand/collapse, search by tag/role/class/text, synchronized hover & selection, and clear `unmapped` badges with explanations.
- **`VisualPropertiesInspector.tsx`**: Organized sections for Identity & Source Location (with **Jump to Code** into CodeMirror), Text Content, Classes & Responsive Viewport, Layout & Size, Spacing, Flexbox & Grid, Typography, Color & Background, Border/Radius/Shadow, Visibility, and Structure (Insert / Delete) with live diff review before applying.
- **`VisualEditorPanel.tsx`** & **`LivePreviewPanel.tsx`**: Integrated **Visual** right-panel mode in `WorkspaceView.tsx`, plus **Tablet (768px)** viewport support alongside Desktop, Mobile, and Full.

## Security Boundaries & Limitations

- **Cross-origin & token isolation:** Every `postMessage` between the sandboxed preview iframe and the NOVA host requires both an exact loopback origin match and an exact per-runtime `previewToken` match.
- **Zero `eval` / zero remote scripts:** The visual bridge script is inline, self-contained, and uses only standard DOM APIs.
- **No OS-level container sandbox:** Like Phases 5–7, local preview execution runs in a scrubbed child process on `127.0.0.1`, not an OS container/VM.
- **Unmapped elements:** Third-party library DOM, capitalized React components that don't forward `data-*` attributes, and dynamically constructed DOM nodes without static `data-nova-source` markers are clearly flagged as unmapped with mutations disabled.
- **Static CSS stylesheets:** Visual style edits target inline JSX `style={{ ... }}` / HTML `style="..."` and `className`/`class` attributes; editing external `.css` rule selectors remains a CodeMirror/AI workflow.

## Testing & Verification

```bash
npm run typecheck
npm run lint
npm test
npm run build
npm run smoke:runtime
npm run smoke:fullstack
npm run smoke:production
npm audit
```
