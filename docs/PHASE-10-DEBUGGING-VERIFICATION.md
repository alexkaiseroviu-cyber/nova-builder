# NOVA BUILDER — Phase 10: AI Debugging, Automated Testing & Verification

## Overview

Phase 10 integrates a real, end-to-end **AI Debugging, Automated Testing & Verification** workflow directly into NOVA BUILDER's Workspace, local Node.js Gateway, AI Provider Engine, and CodeMirror/DiffViewer editing flow.

## Architecture & Workflow

1. **Unified Diagnostics Engine (`src/core/debugging/diagnosticsEngine.ts`)**
   - Normalizes diagnostics from TypeScript (`tsc`), ESLint, Vite/esbuild builds, Vitest & Node test runner (`node --test`), runtime/browser/backend errors, SQLite database/migration failures, and dependency resolution errors.
   - Deduplicates equivalent errors via deterministic fingerprinting, links related/cascading file diagnostics, and extracts secret-redacted surrounding `sourceContext` lines.
2. **AI Root-Cause Analysis (`src/core/debugging/aiDebugger.ts`)**
   - Provider-agnostic: runs through the existing `GatewayAIClient` and user's configured provider/model.
   - Selects only relevant source files cited in diagnostics (plus direct relative imports and relevant config files) instead of dumping the entire project.
   - Parses untrusted AI responses strictly into `RootCauseDiagnosis` (root cause summary, confidence `high`|`medium`|`low`, observable evidence, affected files/symbols, root vs cascading links, and minimal `proposedFixes`).
3. **Fix Review, Atomic Apply & Conflict Protection (`src/core/debugging/fixApplicator.ts`)**
   - Every proposed fix can be inspected in NOVA BUILDER's Side-by-Side / Unified `DiffViewer` before applying.
   - Explicit **Approve & Apply Fix** is required by default.
   - Captures baseline content hashes before diagnosis and refuses to silently overwrite newer user edits (surfaces `FixApplyConflict` warnings).
   - Captures pre-change `FixFileSnapshot[]` for one-click atomic revert.
   - Marks newly applied fixes as `unverified` until real verification checks run and pass.
4. **Isolated Verification Engine (`gateway/verification/`)**
   - Exposes `POST /api/verification/detect`, `POST /api/verification/run`, `POST /api/verification/cancel`, `GET /api/verification/status`, and `GET /api/verification/history`.
   - Detects available checks (`typecheck`, `lint`, `test`, `db_migration`, `runtime_startup`, `build`) and selects relevant checks from changed files or diagnostic categories.
   - Reports each check independently with truthful statuses: `passed`, `failed`, `skipped`, `timed_out`, `canceled`, or `unverified`.
5. **Opt-In Bounded Autonomous Debugging (`src/core/debugging/autonomousDebugger.ts`)**
   - Explicitly opt-in; defaults to `requireApprovalBeforeApply: true`.
   - Enforces hard caps on `maxIterations` (1–5), `timeBudgetMs` (5–300s), `maxPatchFiles` (1–10), `maxPatchLines` (10–500), stall detection (stops if the same failure fingerprint repeats with no error reduction), and `AbortSignal` cancellation.
   - Never commits, pushes, deploys, deletes user data, or claims success without passing real verification checks.

## Security & Execution Boundaries

- **Process Execution:** All verification child processes run with `shell: false` using allowlisted local binaries (`tsc`, `eslint`, `vitest`, `vite`, `node --test`, `node --check`). Arbitrary `package.json` shell scripts are never executed through `sh -c`.
- **Environment Isolation:** Uses `buildScrubbedRuntimeEnv` (strict allowlist of base OS vars); host AI provider API keys and secrets are never passed to project verification processes.
- **Secret Redaction & Prompt-Injection Hardening:** `redactSensitiveText` and `sanitizeUntrustedDataForPrompt` redact API keys, Bearer/Basic tokens, JWTs, GitHub tokens, and DB passwords across stdout, stderr, diagnostics, and AI prompts, and wrap untrusted data in escaped data-only tags.
- **Workspace & Path Safety:** Every verification run validates all file paths up front via `WorkspaceMaterializer` (`validateRelativeFilePath`, symlink rejection, canonical root containment, secret `.env` file blocking). Forbidden patch targets (`.git/`, `node_modules/`, `.env*`, `*.pem`, `*.key`) are rejected.
- **Resource & Concurrency Controls:** Per-project concurrency lock (HTTP 409 on overlap), bounded stdout/stderr (256 KiB per stream), configurable timeouts with POSIX process-group cleanup, and `verificationRunner.disposeAll()` on gateway shutdown.

## Usage

1. Open any project in the NOVA BUILDER Workspace and select the **Debug** tab.
2. Click **Run Relevant** or **Run All** to execute isolated verification checks.
3. Filter diagnostics by severity/category and click any `file:line` badge to jump straight to that line in CodeMirror.
4. Click **Analyze Root Cause** to generate a structured AI diagnosis and minimal fix proposal.
5. Click **Inspect Diff** to review changes in Side-by-Side / Unified view, then **Approve & Apply Fix** (with optional **Auto-verify**) or **Reject**. Use **Revert** at any time to restore the pre-fix snapshot.

## Known Limitations

- **Host-Level Isolation Only:** Verification processes run as isolated OS child processes with scrubbed environments and process-group cleanup, not inside Docker/OCI containers (optional Docker/OCI containerized sandboxing is now shipped in Phase 11 via `gateway/sandbox/`; see `docs/RUNTIME-SANDBOX.md`).
- **Allowlisted Checks Only:** Custom arbitrary `package.json` shell scripts are intentionally not executed via a shell for security; projects relying on custom shell pipelines should use standard TypeScript, ESLint, Vitest, Node test runner, Vite, or SQL migrations.
- **Browser E2E / Live Network Assertions:** Headless browser E2E checks (e.g., Playwright) are not executed inside the local verification runner yet; browser console/runtime diagnostics are ingested live from the Phase 5/6 Preview panel.
