# NOVA BUILDER — Phase 4: Filesystem & Code Editor

## Overview

Phase 4 upgrades NOVA BUILDER's workspace into an integrated code editing studio powered by **CodeMirror 6**, wired directly into Phase 3's prompt orchestration, diff preview, and rollback systems rather than operating as a disconnected editor.

## Key Modules

### 1. Canonical Path Validation & Filesystem Core (`src/core/filesystem/`)
- **`pathValidation.ts`**: Single source of truth for relative path normalization and safety checks (rejecting `..`, leading `/` or `\`, Windows drive letters, null bytes, empty segments, and oversized paths). Shared across `ProjectService`, `models.ts`, Phase 3's `responseParser.ts`, and `changeApplicator.ts`.
- **`fileTree.ts`**: Pure hierarchical tree builder (folders-first, alphabetical) that overlays Phase 3's staged `GenerationPlan` operations (`+` create including virtual staged files, `~` update, `-` delete) and aggregates folder-level pending counts.
- **`search.ts`**: Project-wide multi-file search with case-sensitive toggle, match counts, line/column offsets, and highlighted snippet segments (searching live unsaved drafts as well as persisted files).
- **`formatter.ts`**: Deterministic client-side formatter — strict 2-space pretty-printing for JSON (reporting `FormatError` on invalid JSON without corrupting buffers) and newline/tab/trailing-whitespace normalization for source files.
- **`diff.ts`**: LCS-based line diff engine generating both **Unified** and **Side-by-Side** rows with old/new line numbers (with linear fallback for very large files).
- **`codeMirrorSetup.ts`**: CodeMirror 6 extension builder supporting TS, TSX, JS, JSX, HTML, CSS, JSON, and Markdown syntax highlighting, line numbers, bracket matching, in-file search/replace, undo/redo history, and a dark studio theme matching NOVA BUILDER.

### 2. Deep Phase 3 <-> Phase 4 Workspace Integration (`src/components/workspace/`)
- **`FileTree.tsx`**: Collapsible folder hierarchy with create, inline rename/move across folders, duplicate (`ProjectService.duplicateFile`), delete file, and delete folder (`ProjectService.deleteFolder`) with confirmation dialogs. Displays live pending-generation badges (`+` / `~` / `-`); clicking a badge opens the in-workspace Diff Viewer.
- **`EditorTabs.tsx` & `CodeEditor.tsx`**: Multi-tab bar with dirty indicators, pending badges, close / close-others actions, `Cmd/Ctrl+S` save, Format button, and a bottom status bar (path, detected language, `Ln X, Col Y`, file size, saved/modified status). Switching tabs automatically updates `activeFilePath` for Phase 3's `contextBuilder`.
- **`DiffViewer.tsx`**: In-workspace Diff View inside the main editor pane with **Side-by-Side** and **Unified** toggle, rationale display, quick **Apply Plan** / **Discard** controls for pending plans, and historical snapshot diff inspection from `GenerationPanel`'s History tab.
- **Buffer Synchronization**: Applying or rolling back a Phase 3 generation automatically purges stale unsaved drafts for all touched files, closes tabs for deleted files, and refreshes the active editor buffer.
- **`SearchPanel.tsx` & `QuickOpenModal.tsx`**: Left-sidebar Search tab (`Cmd/Ctrl+Shift+F`) with click-to-jump-to-line, plus Quick Open modal (`Cmd/Ctrl+P`) with keyboard navigation across all project and virtual staged files.

## Verification
- `npm run typecheck` (web + gateway): 0 errors
- `npm run lint`: 0 errors, 0 warnings
- `npm test`: 14 test suites / 47 tests passed (including 10 new Phase 4 unit & UI tests)
- `npm run build`: Web (`dist/`) and Gateway (`dist-gateway/`) production bundles pass

## Known Limitations
- The client-side formatter performs deterministic JSON pretty-printing and code whitespace/indentation normalization rather than full AST formatting (e.g. Prettier).
- The web production bundle exceeds Vite's default 500 kB chunk warning due to CodeMirror 6 language packs (can be code-split with dynamic imports in a future optimization pass).
- Generated applications do not yet execute in a live preview sandbox (planned for **Phase 5 — Local Runtime & Live Preview**).
