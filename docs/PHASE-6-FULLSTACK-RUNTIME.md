# Phase 6 — Full-Stack Generation & Backend Runtime

## Overview

Phase 6 extends NOVA BUILDER from a frontend-only local preview environment into a complete local full-stack development platform supporting React + TypeScript frontends, Node.js + TypeScript HTTP API backends, unified `/api/*` reverse proxying, local SQLite databases and transactional migrations, authentication scaffolding, explicit user-approved dependency installation, secret-safe environment configuration, and full-stack AI generation and repair.

All Phase 6 capabilities reuse NOVA BUILDER's existing Phases 0–5 infrastructure (canonical path validation, `ProjectService`, IndexedDB persistence, `GenerationOrchestrator` diff/apply/rollback pipeline, `RuntimeManager`, `Diagnostics`, and CodeMirror 6 editor) without introducing duplicate subsystems.

## Full-Stack Project Structure

NOVA supports multiple project types detected from actual project files (never inferred from project names):

- **Full-Stack React + Node.js (`fullstack-react-node`)**: e.g. `frontend/`, `backend/`, `shared/`, `database/migrations/`, `.env.example`, `package.json`.
- **Standalone Node.js HTTP API (`node-api`)**: e.g. `src/server/index.ts` or `backend/src/server.ts` without `index.html`.
- **React + TypeScript Web (`vite-react`)** and **Static Web (`static-web`)** (Phase 5 compatibility preserved).

Starter templates include **Full-Stack React + Node + SQLite (`fullstack-app`)** and **Node.js API Starter (`fullstack-api`)**.

## Runtime Architecture & Backend Execution Model

- **Browser UI Process**: React 19 + IndexedDB workspace UI. Generated backend code never executes inside NOVA's browser UI process.
- **Local Gateway (`gateway/server.ts`, loopback `127.0.0.1:8787`)**: Coordinates workspace materialization, SQLite database inspection/migrations, explicit npm installs, and managed child processes via `RuntimeManager`.
- **Backend Worker (`gateway/runtime/backendWorker.ts`)**: Spawned via `child_process.spawn(process.execPath, ..., { shell: false })` with an allowlist-only scrubbed environment (`buildProjectBackendEnv`). Compiles TypeScript backend entry points using `esbuild` (`platform: "node"`, `format: "esm"`, `packages: "external"`) inside the isolated temporary workspace, allocates an ephemeral loopback port on `127.0.0.1`, verifies readiness via `/api/health`, and emits structured `__NOVA_DIAG__` diagnostics on compile or runtime errors.

## API Routing & Unified Full-Stack Preview Proxy

- `gateway/runtime/previewWorker.ts` serves the frontend from `frontend/` (or workspace root) and proxies all `/api` and `/api/*` requests to the validated loopback `NOVA_RUNTIME_BACKEND_URL`.
- Frontend code calls relative `/api/*` routes with zero hardcoded machine-specific backend ports.
- Proxy enforces a 2 MB request body limit, 15s upstream timeout, `x-correlation-id` tracing, and strips internal `x-nova-*` headers. It never forwards arbitrary external URLs.
- **Independent Service Restart**: `POST /api/runtime/restart-service` restarts only the backend (updating the preview proxy target via token-authenticated `/__nova_internal__/set-backend`) or only the frontend without unnecessarily restarting the other service.
- **API Explorer**: Discovers routes from backend source files, generates an on-demand OpenAPI 3.1 contract, and executes real HTTP requests against the running loopback runtime via `POST /api/runtime/api-test`.

## Database Adapters & Migration Safety

- Modular `DatabaseAdapter` interface (`gateway/runtime/sqliteAdapter.ts`) with initial `SqliteDatabaseAdapter` backed by Node's built-in `node:sqlite` (`DatabaseSync`) — zero native compilation and no remote database required. Future PostgreSQL or other adapters can implement the same interface.
- Databases are stored per-project inside `<workspaceRoot>/.nova-data/app.sqlite` with `PRAGMA foreign_keys = ON`.
- Idempotent transactional migration runner tracks applied migrations in `_nova_migrations`, rolls back failed migrations cleanly, and inspects real tables, columns, primary keys, foreign keys, indexes, and row counts.
- **Destructive Safety Checks**: `analyzeMigrationSql` flags `DROP TABLE`, `DROP COLUMN`, `TRUNCATE TABLE`, and unqualified `DELETE FROM`. Applying destructive migrations is rejected unless explicit confirmation (`confirmDestructive: true`) is provided.
- **Honest Reversibility**: Migrations are marked reversible (`hasRollback: true`) only when an explicit `-- @down` rollback SQL section is present.
- **Safe Sample Records**: Table sample views mask sensitive columns (`password_hash`, `token_hash`, `secret`, etc.) as `[REDACTED]`.

## Authentication Scaffolding

The `fullstack-app` starter includes real local authentication scaffolding (`backend/src/middleware/auth.ts`):

- Registration, login, `/api/auth/me`, logout, and protected `/api/tasks` routes.
- Established cryptography via `node:crypto`: `scryptSync` with per-user random 16-byte salt, `timingSafeEqual` verification, and HMAC-SHA256 hashed session tokens using a runtime-provided `SESSION_SECRET` (never hardcoded).
- `HttpOnly; SameSite=Lax` cookie support plus `Authorization: Bearer` support and per-IP login rate limiting.
- **Security Posture**: This authentication scaffolding is intended for local development and prototyping. It is **not** claimed to be production-hardened without an external security review, HTTPS/Secure cookie enforcement, and production session/rate-limit storage.

## Explicit Dependency Installation

- NOVA **never** silently runs `npm install`.
- `POST /api/runtime/dependencies/plan` inspects `package.json`, validates every package name and semver range (rejecting protocols like `file:`, `git+`, shell metacharacters, flags, and traversal), and warns about lifecycle scripts.
- `POST /api/runtime/dependencies/install` requires `approved: true` and runs `npm install --ignore-scripts --no-audit --no-fund --package-lock` via `NpmPackageManagerAdapter` with `shell: false`, scrubbed env, output capture, and `AbortSignal` cancellation.
- **Supply-Chain Risk**: User approval and `--ignore-scripts` reduce install-time execution risk, but importing third-party npm packages still executes external code inside the project's child process.

## Environment Configuration & Secret Protections

- Parses `.env.example` and separates frontend-public (`VITE_*` / `PUBLIC_*`) from backend-private variables.
- Secret `.env` files are rejected from runtime materialization, excluded from AI generation prompts, and stripped from project JSON exports by default.
- Host and NOVA gateway secrets (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `NVIDIA_API_KEY`, `NOVA_GATEWAY_*`, etc.) are never inherited by or overridable into generated project runtimes.
- Runtime logs, diagnostics, API test outputs, and AI repair prompts automatically redact API keys, Bearer tokens, JWTs, passwords, session cookies, and configured project secret values.

## Security Boundary & Known Limitations

- **Child-Process Isolation vs OS Sandboxing**: Frontend and backend workers run as managed local Node.js child processes with scrubbed environments and canonicalized workspace paths. This is **not** an OS-level container, VM, or kernel sandbox; generated backend code can access OS resources permitted to the local user account.
- **Node.js Version**: Local SQLite uses Node's built-in `node:sqlite` (available in Node 22.13+ and Node 24+).
- **Bundle Size**: The web production bundle is ~1.05 MB (~331 kB gzip) due to CodeMirror 6 language packs and workspace panels; lazy-loading editor/panel chunks is a future optimization.
- **OAuth / External Identity & Remote Databases**: Remain modular future integrations.

## Setup & Testing

```bash
# Run web UI + local gateway together
npm run dev:all

# Typecheck, lint, unit/integration/UI tests, and production builds
npm run typecheck
npm run lint
npm test
npm run build

# Real child-process runtime smoke tests (no mocks)
npm run smoke:runtime
npm run smoke:fullstack
```
