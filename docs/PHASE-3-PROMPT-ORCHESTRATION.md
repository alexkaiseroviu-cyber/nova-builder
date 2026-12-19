# Phase 3 — Prompt Orchestration & Application Generation

**Branch:** `feat/phase3-prompt-orchestration`  
**Base Commit:** `a600327dab1f808a69cfc064d1047dbc9cbad9cd` (`main` after PR #3 merge)  
**Status:** Complete & Verified

## 1. Orchestration Architecture (`src/core/generation/`)

- **`models.ts`:** Typed contracts for `GenerationRequest`, `GenerationPlan`, `FileChangeOperation` (`create` | `update` | `delete`), `FileSnapshot`, `DiffSummary`, `DiffLine`, and `GenerationRecord` (`pending` | `streaming` | `planned` | `applied` | `rolled_back` | `failed` | `cancelled`).
- **`contextBuilder.ts`:** Builds deterministic, bounded project context from the active `Project`. Prioritizes the currently open file first, followed by key entry points (`package.json`, `index.html`, `src/App.tsx`, `src/main.tsx`, `src/index.ts`, `README.md`), enforcing configurable character and file-count budgets so large projects never overflow context windows.
- **`responseParser.ts`:** Treats all AI output as **untrusted**. Extracts raw or fenced JSON plans and validates:
  - Non-empty `summary` and `operations` array (capped at 30 operations per batch).
  - Strict relative file paths (rejects `..` traversal, leading `/` or `\` or drive-letter absolute paths, null bytes, and unsafe path segments).
  - Duplicate target paths within a single batch.
  - Required string `content` (capped at 250,000 chars) on `create`/`update`.
  - Conflict checks against existing project files (`create` cannot overwrite existing files; `update`/`delete` require existing files).
- **`changeApplicator.ts`:** Computes exact pre-apply `FileSnapshot`s and line-level `DiffSummary` previews before mutating state. `applyOperationsAtomically()` validates the full batch upfront and returns a new immutable `Project` snapshot; `restoreSnapshotsAtomically()` restores exact prior contents (deleting newly created files and recreating deleted files).
- **`orchestrator.ts`:** `GenerationOrchestrator` streams plans through the Phase 2 `GatewayAIClient` with `AbortController` cancellation, persists every generation run to storage, and exposes explicit `applyGeneration()` and `rollbackGeneration()` methods.

## 2. Persisted Generation History (IndexedDB v2)

- Upgraded `IndexedDBStorageAdapter` to `DB_VERSION = 2`, adding the `generations` object store indexed by `projectId` and `createdAt` while preserving all existing v1 `projects` and `settings` data.
- Deleting a project automatically deletes its associated `generations` records in the same transaction.
- `MemoryStorageAdapter` implements the identical `GenerationStorageAdapter` contract for deterministic tests.

## 3. Workspace UI (`src/components/workspace/GenerationPanel.tsx`)

- Tabbed right-side AI Builder panel (`Generate`, `History`, `Providers`).
- **Generate tab:** Active provider/model display, honest offline-gateway / unconfigured-provider banner, natural-language prompt input, streaming output preview with **Cancel**, reviewable **Generation Plan & File Diff Preview**, and explicit **Apply Changes** / **Discard** controls.
- **History tab:** Lists persisted per-project `GenerationRecord`s with status badges and one-click **Rollback Changes** (with explicit confirmation dialog).

## 4. Verification Summary

- `npm run typecheck` (web + gateway): Passed (0 errors)
- `npm run lint`: Passed (0 errors, 0 warnings)
- `npm test`: Passed (12 test files, 37 tests)
- `npm run build` (web + gateway): Passed

## 5. Known Limitations

- Requires the local Node AI gateway (`npm run dev:gateway` or `npm run dev:all`) and a configured AI provider (or local Ollama model) to run live generations.
- Diff preview uses a deterministic line-by-line diff; richer side-by-side Monaco diff views and syntax highlighting are scheduled for **Phase 4**.
- Generated code is not yet executed in an isolated preview sandbox; local runtime & live preview arrive in **Phase 5**.
