# Phase 11 — Containerized Sandbox Runtime, Deployment Lifecycle & Production Release Readiness

## Summary

Phase 11 completes NOVA BUILDER's transition to a hardened, production-ready platform inside the existing application architecture:

1. **Containerized Sandbox Runtime (`src/core/sandbox/`, `gateway/sandbox/`, `LivePreviewPanel.tsx`):**
   - Added typed `SandboxRuntime` abstraction, `DockerSandboxRuntime`, `ChildProcessDockerRunner`, `SandboxManager`, and `/api/sandbox/*` routes.
   - Enforces non-root, read-only rootfs, `--cap-drop=ALL`, `no-new-privileges`, resource/PIDs/duration/concurrency limits, canonical mount validation, symlink/host-root/docker-socket blocking, AI secret env stripping, optional isolated PostgreSQL internal networking, and stale sandbox cleanup.
   - Degrades truthfully when Docker is unavailable and never claims container isolation for the local child-process runtime.

2. **Environment & Deployment Lifecycle (`src/core/deployment/`, `gateway/deployment/deploymentManager.ts`, `BuildDeployPanel.tsx`):**
   - Added `development`/`staging`/`production` environments, gateway-checked secret references (no raw values in frontend/logs/exports), deterministic SHA-256 `DeploymentManifest` versioning, SSRF-safe health checks, staging-to-production promotion, versioned rollback, cancellation, connector capability badges, and actionable `recoveryGuidance`.

3. **Accessibility & Product Quality (`useAccessibleDialog.ts`, `App.tsx`, `TopNav.tsx`, `ErrorBanner.tsx`, `index.css`, modals):**
   - Implemented WCAG focus trapping, Escape-to-close, and focus restoration across all 5 dialogs (`ConfirmDialog`, `CreateProjectModal`, `RenameProjectModal`, `ImportRepoModal`, `QuickOpenModal`).
   - Added skip-to-main-content link, resolved nested `<main>` landmarks, added `aria-current="page"`, `aria-live="assertive"` error announcements, high-contrast `:focus-visible`, and `prefers-reduced-motion`.

4. **Operational Resilience (`src/core/storage/resilience.ts`, `src/core/resilience/taskJournal.ts`, `WorkspaceView.tsx`):**
   - Added IndexedDB corruption repair on read, cross-session interrupted-task tracking, unsaved draft buffer preservation with non-destructive Workspace recovery banner, structured operational failure classification, and full gateway shutdown cleanup across runtime, sandbox, build, git, and verification subsystems.

5. **Baseline Defect Fixes & Release Verification (`scripts/sandbox-smoke-test.ts`, `scripts/release-readiness.ts`):**
   - Resolved 2 high-severity `npm audit` vulnerabilities (`parse5` via `jsdom`) -> **0 vulnerabilities**.
   - Resolved Rollup circular chunk warning (`vendor-codemirror-langs` <-> `vendor-codemirror-core`) by isolating `vendor-lezer` -> **0 build warnings**.
   - Added `npm run smoke:sandbox` and `npm run verify:release` generating truthful `docs/RELEASE-READINESS-REPORT.md`.
