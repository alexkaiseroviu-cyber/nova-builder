# NOVA BUILDER

Self-owned, modular AI application builder with pluggable AI providers, local-first project persistence, and optional deployment connectors.

> **Current Status:** Phases 0–11 are merged into `main`. **Phase 12 — Plugin Platform Foundation** is implemented on `feat/phase12-plugin-platform` and awaiting CI verification.
- **Phase 12 — Plugin Platform Foundation** (`docs/PHASE-12-PLUGIN-PLATFORM.md`): Installable declarative plugin manifests, explicit permission review, persistent plugin lifecycle, Plugin Studio, and a fixed safe command host. Imported JavaScript is never executed.
- **Phase 8 — Visual Editor & Bidirectional Source-Canonical Editing** (`docs/PHASE-8-VISUAL-EDITOR.md`): Dev-only JSX/HTML source instrumentation, origin/token-authenticated preview bridge, interactive canvas selection, Visual Component Tree, Visual Properties Inspector with Jump-to-Code, source-canonical text/style/class/responsive/insert/delete edits, grouped undo/redo with conflict detection, and verified zero leakage into production builds or ZIP exports.
- **Phase 7 — Production Build, Portable Export, Deployment Providers & Production Hardening** (`docs/PHASE-7-PRODUCTION-BUILD-DEPLOY.md`): Isolated child-process production builds (`frontend`, `backend`, `fullstack`), standards-compliant portable ZIP export with manifest verification and secret exclusion, server-side Vercel/Render/Cloudflare/Docker Compose providers, PostgreSQL adapter alongside SQLite, Workspace Build/Export/Deploy UI, bundle code-splitting, and 0 `npm audit` vulnerabilities.
- **Phase 6 — Full-Stack Generation & Backend Runtime** (`docs/PHASE-6-FULLSTACK-RUNTIME.md`): Isolated Node.js/TypeScript backend runtime, unified `/api/*` preview proxy, real `node:sqlite` database & transactional migrations, `scrypt` authentication scaffolding, explicit `--ignore-scripts` dependency installation, secret-safe environment config, and full-stack AI repair.

## Core Ownership Principles

- **Portable & User-Owned:** Projects and generated source files live in local-first browser storage (IndexedDB) and can be exported at any time as portable JSON bundles.
- **Pluggable AI via Optional Local Gateway:** Real provider adapters (OpenAI, Anthropic, Google Gemini, Ollama/Local, Generic HTTP) run inside a lightweight Node.js + TypeScript gateway (`gateway/`), keeping API keys out of browser JavaScript and IndexedDB.
- **Extensible, Permission-Scoped Plugins:** NOVA Plugin Manifest v1 extensions are imported and managed locally through Plugin Studio. The initial host supports bounded file creation, clipboard writes, and HTTPS links without evaluating third-party JavaScript.
- **Optional Hosting:** Deployment targets are optional connectors registered through `DeploymentConnectorRegistry`. Self-hosted/portable export works today.
- **Honest Capabilities:** No fabricated AI responses or simulated connection tests; provider availability and gateway online/offline status are reported honestly.

## Technology Stack

- **Frontend:** React 19 + TypeScript (strict) + Vite 6 + Tailwind CSS v4 + Lucide Icons
- **Local AI Gateway:** Node.js (`node:http`) + TypeScript (`tsconfig.gateway.json`), SSE streaming, AbortController timeouts/cancellation, SSRF guard
- **Persistence:** IndexedDB (`IndexedDBStorageAdapter`) behind `NovaStorageAdapter`, with `MemoryStorageAdapter` for tests/fallback
- **Quality & Testing:** Vitest + React Testing Library + `fake-indexeddb` + jsdom + ESLint 9 flat config + GitHub Actions CI

## Setup & Commands

Requires Node.js 20+ (verified on Node 24.22 / npm 11.21) and npm.

```bash
# 1. Install dependencies
npm install

# 2. Optional: configure server-side AI provider keys for the local gateway
cp .env.example .env
# Edit .env with only the provider keys you plan to use (never commit .env)

# 3. Run both frontend (Vite) and local AI gateway together
npm run dev:all

# Or run them separately:
npm run dev           # Vite frontend only (http://localhost:5173)
npm run dev:gateway   # Local Node AI gateway only (http://127.0.0.1:8787)

# Quality & Verification
npm run typecheck     # Type-check web + gateway (strict mode)
npm run lint          # ESLint 9 flat config across src/ and gateway/
npm test              # Run all 130 Vitest automated tests (no real API keys needed)
npm run smoke:fullstack  # Run real full-stack frontend + backend + SQLite smoke test
npm run smoke:production # Run real production build + portable ZIP export + standalone run smoke test
npm run smoke:runtime # Run real child-process local runtime smoke test
npm run smoke:git     # Run real end-to-end Git init/commit/branch/remote/conflict smoke test
npm run smoke:debugging # Run real end-to-end AI debugging, atomic fix & verification smoke test
npm run build         # Build production web bundle (dist/) + gateway (dist-gateway/)
npm run start:gateway # Run compiled production gateway
npm run preview       # Preview compiled web bundle
```

## Documentation

- [`docs/PHASE-0-AUDIT.md`](docs/PHASE-0-AUDIT.md) — Initial repository audit and stack selection
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — Modular monolith + optional local gateway architecture
- [`docs/PHASE-1-IMPLEMENTATION.md`](docs/PHASE-1-IMPLEMENTATION.md) — Phase 1 platform foundation report
- [`docs/PHASE-2-AI-PROVIDER-ENGINE.md`](docs/PHASE-2-AI-PROVIDER-ENGINE.md) — Phase 2 AI Provider Engine implementation report
- [`docs/PHASE-3-PROMPT-ORCHESTRATION.md`](docs/PHASE-3-PROMPT-ORCHESTRATION.md) — Phase 3 prompt orchestration, diff preview, atomic apply & rollback report
- [`docs/AI-PROVIDERS.md`](docs/AI-PROVIDERS.md) — Provider setup, streaming contract, and adding new adapters
- [`docs/SECURITY-CREDENTIALS.md`](docs/SECURITY-CREDENTIALS.md) — Credential isolation, SSRF protection, and threat model
- [`docs/PHASE-4-FILESYSTEM-EDITOR.md`](docs/PHASE-4-FILESYSTEM-EDITOR.md) — Phase 4 filesystem, CodeMirror 6 editor & integrated diff viewer report
- [`docs/PHASE-5-LOCAL-RUNTIME-PREVIEW.md`](docs/PHASE-5-LOCAL-RUNTIME-PREVIEW.md) — Phase 5 local runtime engine, live preview, diagnostics & AI repair report
- [`docs/PHASE-6-FULLSTACK-RUNTIME.md`](docs/PHASE-6-FULLSTACK-RUNTIME.md) — Phase 6 full-stack backend runtime, proxy & SQLite report
- [`docs/PHASE-7-PRODUCTION-BUILD-DEPLOY.md`](docs/PHASE-7-PRODUCTION-BUILD-DEPLOY.md) — Phase 7 production build, portable export, deployment providers & PostgreSQL report
- [`docs/PHASE-8-VISUAL-EDITOR.md`](docs/PHASE-8-VISUAL-EDITOR.md) — Phase 8 visual editor & bidirectional source-canonical editing report
- [`docs/PHASE-9-GIT-SOURCE-CONTROL.md`](docs/PHASE-9-GIT-SOURCE-CONTROL.md) — Phase 9 real Git source control, security boundaries & repository portability report
- [`docs/PHASE-10-DEBUGGING-VERIFICATION.md`](docs/PHASE-10-DEBUGGING-VERIFICATION.md) — Phase 10 unified diagnostics, AI root-cause debugging, isolated verification & bounded autonomous debug report
- [`docs/PHASE-11-SANDBOX-RELEASE-READINESS.md`](docs/PHASE-11-SANDBOX-RELEASE-READINESS.md) — Phase 11 containerized sandbox runtime, deployment lifecycle, accessibility, resilience & release readiness report
- [`docs/PHASE-12-PLUGIN-PLATFORM.md`](docs/PHASE-12-PLUGIN-PLATFORM.md) — Phase 12 manifest format, Plugin Studio, permission gates, lifecycle, supported commands & security boundaries
- [`docs/RUNTIME-SANDBOX.md`](docs/RUNTIME-SANDBOX.md) — Containerized sandbox runtime architecture, security posture & host prerequisites
- [`docs/DEPLOYMENT-LIFECYCLE.md`](docs/DEPLOYMENT-LIFECYCLE.md) — Multi-environment deployment, secret references, promotion, rollback & health checks
- [`docs/RELEASE-READINESS-REPORT.md`](docs/RELEASE-READINESS-REPORT.md) — Automated release-readiness verification report
- [`docs/ROADMAP.md`](docs/ROADMAP.md) — Reconciled 12-phase roadmap (Phase 0 through Phase 11)

### Phase 13 — Plugin Runtime, Developer SDK & Marketplace Infrastructure

- Isolated plugin runtime (`src/core/plugins/runtime/`) with Web Worker / `node:vm` sandboxing, granular capabilities, live grant revocation, and resource limits.
- Official TypeScript Developer SDK in `packages/nova-plugin-sdk/` (`@nova-builder/plugin-sdk`).
- Standardized `.nova-plugin` packaging with SHA-256 integrity, upgrade/rollback, provider-independent marketplace infrastructure, and integrated Plugin Developer Studio.
- Documentation: `docs/PHASE-13-PLUGIN-RUNTIME.md`, `docs/PLUGIN-DEVELOPER-GUIDE.md`, `docs/PHASE-13-SECURITY-REVIEW.md`, `docs/PHASE-13-VERIFICATION-REPORT.md`.
