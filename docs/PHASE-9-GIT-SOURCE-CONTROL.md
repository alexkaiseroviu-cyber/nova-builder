# Phase 9 — Git Integration, Source Control & Repository Portability

## Overview
Phase 9 delivers real Git source control and repository portability inside NOVA BUILDER. All Git operations execute against real local Git repositories managed by the local Node.js gateway using the system `git` CLI (`shell: false`), synchronized coherently with the Workspace filesystem, CodeMirror editor, Visual Editor, and Live Preview.

## Architecture & Process Execution Model
- **Shared Contracts & Client (`src/core/git/`):**
  - `contracts.ts` — Typed contracts for status, staged/unstaged/untracked/conflicted changes, branches, paginated commit history, commit detail/compare, unified diff hunks, remotes, merge conflicts (`:1:` base, `:2:` current, `:3:` incoming), import results, and categorized errors (`auth`, `conflict`, `dirty-tree`, `invalid-ref`, `not-a-repo`, `network`, `security`, `unknown`).
  - `gitClient.ts` — Browser-to-gateway HTTP client for all `/api/git/*` endpoints with `AbortSignal` cancellation and typed `GitClientError` propagation.
- **Gateway Git Engine (`gateway/git/`):**
  - `gitValidation.ts` — Canonical path validation (blocking `..`, null bytes, `.git/` targeting, and symlink escapes), strict branch/ref/remote name validation (blocking leading `-` argument injection), HTTPS-only remote URL validation with SSRF protection and embedded-credential rejection, and conflict-marker detection.
  - `gitRunner.ts` — Spawns `git` with `shell: false`, an allowlist-scrubbed environment (`GIT_TERMINAL_PROMPT=0`, `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null`), bounded output caps, `AbortSignal` cancellation, and mandatory safety flags:
    `-c core.hooksPath=/dev/null -c core.fsmonitor=false -c core.autocrlf=false -c protocol.ext.allow=never -c credential.helper= -c core.quotePath=false`.
  - `gitRepositoryManager.ts` — Manages per-project Git working trees under `.nova-git-repos/<projectId>` with per-project async mutex locking so concurrent Git operations never corrupt `.git/index`.
  - `gitRoutes.ts` — Dedicated `/api/git/*` route handler wired into `gateway/server.ts` with graceful child-process cleanup on shutdown.
- **Workspace & Dashboard UI (`src/components/git/`):**
  - `GitPanel.tsx` — Workspace **Git** right-panel tab + header branch/status badge: repository initialization, branch selector & management (create, switch with dirty/unsaved/runtime warning, rename, safe delete), staged/unstaged/untracked file lists, stage/unstage, confirmed discard, commit message validation with unsaved CodeMirror buffer warning, and click-to-inspect in `DiffViewer`.
  - `GitHistoryPanel.tsx` — Bounded paginated commit history, commit detail inspection, commit-to-commit comparison, per-file restore, safe `git revert`, and branch-from-commit.
  - `GitRemoteSection.tsx` — Remote management, server-side auth status indicator, and Fetch/Pull/Push with divergence and conflict handling.
  - `GitConflictResolver.tsx` — 3-way base/current/incoming conflict inspector, accept-current/accept-incoming/manual resolution editor, conflict-marker validation before staging, pre-resolution backup snapshots, abort merge, and confirmed merge completion.
  - `ImportRepoModal.tsx` — Dashboard modal for importing existing repositories from HTTPS remotes, local directories, or ZIP archives with automatic runtime detection.

## Security & Credential Handling
- **No Hook Execution:** Imported or malicious `.git/hooks/*` scripts and `core.fsmonitor` hooks are neutralized on every command via `-c core.hooksPath=/dev/null -c core.fsmonitor=false`.
- **No Argument Injection:** Every branch, ref, remote name, and remote URL rejects leading `-`, and all file/ref commands use `--` argument separators.
- **Server-Side-Only Credentials:** Private HTTPS remote operations read `GITHUB_TOKEN` or `GIT_TOKEN` from the local gateway `.env` and pass an ephemeral per-command `http.extraHeader` without ever writing tokens to `.git/config`, IndexedDB, project files, logs, or exports. All outputs and errors pass through `redactSecrets`.
- **Safe Import Boundaries:** Local directory and ZIP imports exclude `.env`, private keys, `node_modules`, build artifacts, and symlinks, and enforce file-count and total-size caps.

## Known Limitations
- Live cloud remote push/pull (e.g., GitHub) requires configuring `GITHUB_TOKEN` or `GIT_TOKEN` in the local gateway `.env`; automated CI and smoke tests verify full real remote operations against real local bare Git repositories.
- SSH remotes (`ssh://`, `git@...`) are intentionally blocked in favor of server-authenticated HTTPS remotes to prevent arbitrary SSH command/agent injection.
- Interactive rebase and history-rewriting operations (`git push --force`, `git reset --hard`) are intentionally omitted in favor of safe, non-destructive workflows (`git revert`, confirmed discard, and branch switching).
