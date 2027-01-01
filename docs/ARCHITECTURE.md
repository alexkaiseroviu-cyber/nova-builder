# NOVA BUILDER — Architecture

## 1. Architectural Style

NOVA BUILDER is a **TypeScript-first modular monolith** paired with an **optional, lightweight Node.js local AI gateway**:

```
nova-builder/
├── src/                        # Browser SPA (React 19 + Vite 6 + Tailwind v4)
│   ├── core/
│   │   ├── projects/           # Project, ProjectFile, templates, validation, ProjectService
│   │   ├── storage/            # NovaStorageAdapter, IndexedDBStorageAdapter, MemoryStorageAdapter
│   │   ├── settings/           # Non-secret AppSettings & SettingsService
│   │   ├── ai/                 # Shared contracts, NovaProviderError, NovaStreamEvent, GatewayAIClient
│   │   ├── filesystem/         # Canonical path validation, file tree builder, multi-file search, formatter, LCS diff, CodeMirror 6 setup
│   │   ├── generation/         # Context builder, untrusted JSON parser, atomic diff/apply/rollback, GenerationOrchestrator
│   │   ├── plugins/            # Versioned plugin manifests, capability validation, registry, installation lifecycle
│   │   └── deployment/         # DeploymentConnector contracts & DeploymentConnectorRegistry
│   ├── state/                  # AppProvider & dependency-injected AppServices
│   ├── components/             # Dashboard, Workspace, Settings (+ ProviderPlayground), Common
│   └── test/                   # Deterministic Vitest suites (unit, IndexedDB, adapters, SSRF, gateway, UI)
└── gateway/                    # Optional Node.js + TypeScript AI Gateway (node:http)
    ├── index.ts                # CLI entrypoint (loads .env, binds 127.0.0.1:8787)
    ├── server.ts               # Origin allowlist, request validation, JSON + SSE routes
    ├── env.ts                  # .env loader, allowlisted credential lookup, secret redaction
    ├── errors.ts               # 10-category NovaProviderError normalizer
    ├── ssrfGuard.ts            # HTTPS/private-IP/loopback/metadata/DNS-rebinding/redirect guard
    ├── fetchWithTimeout.ts     # AbortController timeout + caller cancel + safe redirect loop
    ├── registry.ts             # ServerProviderRegistry & AIProviderServerAdapter contract
    └── adapters/               # OpenAI, Anthropic, Gemini, Ollama, Generic HTTP adapters
```

## 2. Why an Optional Local Gateway?

- **Zero browser key exposure:** Provider API keys stay in the Node process environment (`.env`), never in browser JavaScript, IndexedDB, or exported project JSON.
- **Consistent CORS, timeouts & streaming:** Centralizes `AbortController` timeouts, client disconnect cleanup, and normalized Server-Sent Events (`start`, `delta`, `done`, `error`).
- **Remains optional:** If the gateway is not running, NOVA BUILDER's Dashboard, Workspace, File Tree, Code Editor, and IndexedDB persistence continue working normally with an honest offline gateway indicator.
- **Future Remote/Self-Hosted Portability:** Because `GatewayAIClient` talks over standard HTTP + SSE (`/api/health`, `/api/ai/providers`, `/api/ai/providers/:id/test`, `/api/ai/generate`, `/api/ai/stream`), the same `gateway/` package can later be hosted remotely behind HTTPS + user authentication without redesigning any provider adapter.

## 3. Core Data Models & Persistence

- **Projects & Files:** Persisted locally in IndexedDB (`nova-builder-db`, schema v3 — `projects`, `settings`, `generations`, and `plugins` stores) via `IndexedDBStorageAdapter`. All persistence goes through `NovaStorageAdapter`.
- **Settings:** Only non-secret configuration (selected provider, model, endpoint URLs, timeout, Generic HTTP non-secret mapping, editor font size) is stored in IndexedDB.

## 4. Shared AI Error & Streaming Contracts

- **10 Normalized Error Categories (`NovaProviderErrorCategory`):** `configuration_error`, `missing_credential`, `authentication_error`, `rate_limit`, `provider_unavailable`, `timeout`, `invalid_request`, `model_unavailable`, `streaming_error`, `unknown_provider_error`.
- **Normalized Stream Union (`NovaStreamEvent`):** `start` → `delta`* → `done` | `error`.

## Phase 5 — Local Runtime Engine, Live Preview & Diagnostics

- **Process Boundary:** Generated web applications never run inside NOVA's browser UI process or directly inside the gateway process. `RuntimeManager` (`gateway/runtime/runtimeManager.ts`) materializes project files into a per-project temporary workspace and spawns a dedicated Node.js child process (`gateway/runtime/previewWorker.ts`) with `shell: false` and an allowlist-only scrubbed environment (`gateway/runtime/envScrubber.ts`).
- **Shared Runtime Core (`src/core/runtime/`):** Strict lifecycle state machine (`lifecycle.ts`), project compatibility detection & config validation (`compatibility.ts`), loopback-only preview URL validation (`previewUrl.ts`), secret-redacting diagnostic normalization & AI repair prompt builder (`diagnostics.ts`), and browser HTTP/SSE `RuntimeClient` (`runtimeClient.ts`).
- **Workspace Integration:** `LivePreviewPanel.tsx` renders the real running application in a sandboxed `<iframe>` with responsive viewport presets and live reload; `DiagnosticsConsolePanel.tsx` surfaces compiler/server/browser diagnostics with click-to-jump into CodeMirror and one-click **"Fix with AI"** wired into Phase 3's reviewable diff pipeline.

## Phase 6 — Full-Stack Backend Runtime, Preview Proxy & SQLite Engine

- **Backend Worker (`gateway/runtime/backendWorker.ts`)**: Isolated Node.js child process (`shell: false`, scrubbed project-scoped env) compiling and running TypeScript HTTP APIs on loopback.
- **Unified Preview Proxy (`gateway/runtime/previewWorker.ts`)**: Routes `/api/*` from the frontend preview origin to the running backend loopback port with independent service restart support.
- **SQLite Database Adapter (`gateway/runtime/sqliteAdapter.ts`)**: Real `node:sqlite` (`DatabaseSync`) schema inspection, transactional migration runner with destructive-operation confirmation, and masked sample queries.
- **Explicit Dependency Installer (`gateway/runtime/dependencyInstaller.ts`)**: Approval-gated `npm install --ignore-scripts` with strict package/version validation and cancellation.
- See [`docs/PHASE-6-FULLSTACK-RUNTIME.md`](./PHASE-6-FULLSTACK-RUNTIME.md) for full details and security boundaries.

## Phase 7 Extensions (Production Build, Export, Deployment & PostgreSQL)

- `src/core/build/` & `gateway/build/` — Isolated child-process production build engine (`esbuild`) with state machine, cancellation, SHA-256 artifact manifests, and history.
- `src/core/export/` & `gateway/export/` — Zero-dependency PKZIP archive builder/safe extractor with path-traversal/symlink guards, secret exclusion, and standalone exported runner.
- `src/core/deployment/` & `gateway/deployment/` — Server-side deployment provider manager (`docker-compose`, `vercel`, `render`, `cloudflare`) with SSRF guard, explicit confirmation, and strict `prepared-only` vs remote execution states.
- `gateway/runtime/postgresAdapter.ts` — Modular PostgreSQL adapter (`pg`) alongside `SqliteDatabaseAdapter` with connection validation, transactional migrations, and SQLite incompatibility detection.

## Phase 8 Extensions (Visual Editor & Bidirectional Source-Canonical Editing)

- `src/core/visual-editor/` — Deterministic JSX/HTML element parser (`sourceParser.ts`), dev-preview-only `data-nova-source` instrumentation (`sourceInstrumentation.ts`), hash-verified source mapper (`sourceMapper.ts`), strict CSS/class/tag/text sanitizers (`sanitizers.ts`), source-canonical edit engine with diff previews (`sourceEditEngine.ts`), grouped undo/redo history with concurrent-edit conflict blocking (`historyManager.ts`), and origin/token-verified preview bridge (`previewBridge.ts`).
- `gateway/runtime/previewWorker.ts` — Dev-only esbuild `nova-source-instrument` plugin and inline visual bridge injection (strictly excluded from production builds and portable ZIP exports).
- `src/components/visual-editor/` — `VisualEditorPanel.tsx`, `VisualEditorToolbar.tsx`, `VisualComponentTree.tsx`, and `VisualPropertiesInspector.tsx` integrated directly into `WorkspaceView.tsx` and `LivePreviewPanel.tsx` (including Desktop / Tablet / Mobile responsive viewport synchronization).

## Phase 9 Extensions (Git Integration, Source Control & Repository Portability)

- `src/core/git/` — Typed Git contracts (`contracts.ts`) and browser-to-gateway `GitClient` (`gitClient.ts`) with `AbortSignal` cancellation.
- `gateway/git/` — Strict Git security validators (`gitValidation.ts`), safe `shell: false` CLI runner with `core.hooksPath=/dev/null` and server-side-only HTTPS token injection (`gitRunner.ts`), per-project mutex-locked `GitRepositoryManager` (`gitRepositoryManager.ts`), and dedicated `/api/git/*` routes (`gitRoutes.ts`).
- `src/components/git/` — Workspace `GitPanel.tsx`, `GitHistoryPanel.tsx`, `GitRemoteSection.tsx`, `GitConflictResolver.tsx`, and Dashboard `ImportRepoModal.tsx` integrated coherently with `ProjectService`, CodeMirror, `DiffViewer`, Visual Editor, and Live Preview.

## Phase 10 Extensions (AI Debugging, Automated Testing & Verification)

- `src/core/debugging/` — Unified Diagnostics Engine (`diagnosticsEngine.ts`) normalizing TypeScript, ESLint, Vite/build, Vitest/Node test, runtime, browser, API, database/migration, and dependency errors with deterministic deduplication and source context; secret redaction and prompt-injection fencing (`redaction.ts`); provider-agnostic AI Root-Cause Analyzer with targeted file selection and strict untrusted JSON parsing (`aiDebugger.ts`); atomic fix applicator with content-hash conflict detection and pre-change snapshot revert (`fixApplicator.ts`); opt-in bounded Autonomous Debugging loop (`autonomousDebugger.ts`); and browser `VerificationClient` (`verificationClient.ts`).
- `gateway/verification/` — Safe check detector & relevance selector (`checkDetector.ts`), isolated child-process `VerificationRunner` (`verificationRunner.ts`, `shell: false`, allowlist-scrubbed env, per-project concurrency lock, timeouts, `AbortSignal` cancellation, process-tree cleanup, bounded output, and in-memory SQLite migration validation), and `/api/verification/*` gateway routes (`verificationRoutes.ts`).
- `src/components/debugging/` — `DebugVerificationPanel.tsx` integrated into `WorkspaceView.tsx` as the **Debug** tab with diagnostics filtering, click-to-jump into CodeMirror, Side-by-Side/Unified `DiffViewer` inspection, Approve/Reject/Revert fix controls, independent verification check reporting, and opt-in bounded autonomous debug controls.

### Phase 11: Containerized Sandbox Runtime, Deployment Lifecycle, Accessibility & Operational Resilience
- `src/core/sandbox/` & `gateway/sandbox/` — Typed `SandboxRuntime` abstraction, `DockerSandboxRuntime` (`shell: false` argv, non-root `1000:1000`, `--cap-drop=ALL`, `--read-only`, `--security-opt=no-new-privileges:true`, resource/PIDs/tmpfs limits, isolated optional PostgreSQL internal network, validated canonical mount paths, AI secret env stripping, stale container cleanup), `SandboxManager` coordinating local-process and Docker/OCI backends truthfully, and `/api/sandbox/*` gateway routes integrated into `LivePreviewPanel.tsx`.
- `src/core/deployment/` & `gateway/deployment/deploymentManager.ts` — `development`/`staging`/`production` environment definitions, gateway-verified secret references (values never leave the gateway), deterministic SHA-256 `DeploymentManifest` versioning (`v1`, `v2`, ...), SSRF-safe health checks, staging-to-production promotion, versioned rollback, cancellation, and failure recovery guidance integrated into `BuildDeployPanel.tsx`.
- `src/components/common/useAccessibleDialog.ts`, `src/index.css`, `src/App.tsx`, `TopNav.tsx`, `ErrorBanner.tsx`, & modal components — WCAG focus trap, Escape-to-close, focus restoration, skip-to-main-content link, `aria-current="page"`, `aria-live="assertive"` error announcements, high-contrast `:focus-visible`, and `prefers-reduced-motion`.
- `src/core/storage/resilience.ts` & `src/core/resilience/taskJournal.ts` — IndexedDB corruption repair (`validateAndRepairProjectRecord` / `validateAndRepairSettingsRecord`), cross-session interrupted task journal, unsaved draft buffer recovery banner in `WorkspaceView.tsx`, and structured operational failure classification.


## Phase 12 — Plugin Platform Foundation

- `src/core/plugins/` — Versioned NOVA Plugin Manifest v1, strict manifest validation, typed command/action contracts, permission checks, registry, and persistent install/enable/disable/uninstall lifecycle.
- `src/core/storage/` — IndexedDB schema v3 adds the `plugins` store; the memory adapter implements the same plugin persistence contract.
- `src/components/plugins/PluginsView.tsx` — Plugin Studio imports and previews manifests, requests explicit permission grants, lists installed extensions, and runs supported commands.
- **Execution boundary:** Imported packages are declarative JSON manifests, not executable JavaScript. The host supports only project-relative file creation, clipboard text, and HTTPS link opening. There is no arbitrary code execution, shell access, unrestricted filesystem access, network-fetch API, or access to AI gateway secrets.
- See [`docs/PHASE-12-PLUGIN-PLATFORM.md`](./PHASE-12-PLUGIN-PLATFORM.md) for the manifest contract, supported capabilities, security boundaries, and verification steps.

## Phase 13 Plugin Runtime, SDK & Marketplace

- **Isolated Runtime (`src/core/plugins/runtime/`):** Executes Manifest v2 plugin code inside a dedicated Web Worker (browser) or isolated `node:vm` context (Node/Vitest) communicating exclusively via capability-checked JSON-RPC. Never exposes host secrets, API keys, tokens, DOM, or raw filesystem/network access.
- **Granular Capabilities (`src/core/plugins/capabilities.ts`):** 15 capabilities across Workspace, Editor, AI, Storage, Network, UI, Events, and System, enforced at runtime with immediate invalidation on permission changes.
- **Developer SDK (`packages/nova-plugin-sdk/`):** Typed plugin authoring API, semver compatibility utilities, and unit test harness.
- **Packaging & Marketplace (`src/core/plugins/packaging/`, `src/core/plugins/marketplace/`):** `.nova-plugin` format with SHA-256 integrity, upgrade/rollback backups in IndexedDB v4, local development catalog, and provider-independent HTTPS remote catalog adapter.
