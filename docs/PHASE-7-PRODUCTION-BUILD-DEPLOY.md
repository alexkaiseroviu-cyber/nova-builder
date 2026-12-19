# NOVA BUILDER — Phase 7: Production Build, Export, Deployment Providers & Production Hardening

## 1. Phase 7 Architecture

Phase 7 extends the Phases 0–6 modular monolith and local Node.js gateway without duplicating existing services:

- **Production Build Engine** (`src/core/build/` + `gateway/build/`):
  - Reuses `detectProjectRuntime`, `WorkspaceMaterializer`, `buildScrubbedRuntimeEnv`, and `redactSecrets`.
  - Runs real `esbuild` production builds inside an isolated child process (`gateway/build/buildWorker.ts`) spawned with `shell: false` and allowlist-only scrubbed environment variables.
  - Supports `frontend` (`vite-react`, `static-web`), `backend` (`node-api`), and `fullstack` (`fullstack-react-node`) targets with independently buildable frontend and backend outputs.
  - Stores artifacts outside live editable workspaces (`<artifactsRoot>/<projectId>/<buildId>/`) with SHA-256 checksums, never silently overwriting prior builds.
  - Supports cancellation (`SIGTERM`/`SIGKILL` + temp cleanup) and tracks per-project build history.
- **Portable Project Export** (`src/core/export/` + `gateway/export/`):
  - Zero-dependency RFC 1951 / PKZIP creator and safe extractor (`gateway/export/zipArchive.ts`) using Node's built-in `node:zlib` and CRC32.
  - Exports complete source, `shared/`, `database/migrations/`, `.env.example`, `README.md`, standalone `scripts/start-exported.mjs` + pre-bundled `dist/backend/server.mjs`, `nova-export-manifest.json`, and optional `Dockerfile`, `docker-compose.yml`, and `.github/workflows/ci.yml`.
  - Strictly excludes `.env`, `.env.*`, `.nova-data/`, `node_modules/`, `.git/`, `*.pem`, `*.key`, and path-traversal entries.
- **Deployment Provider System** (`src/core/deployment/` + `gateway/deployment/`):
  - Extends `DeploymentConnectorRegistry` and adds server-side adapters in `gateway/deployment/providers/` for **Docker Compose / Self-Hosted**, **Vercel**, **Render**, and **Cloudflare Pages / Workers**.
  - Explicitly distinguishes `prepared-only` (manifest/config generated) from remote execution (`queued`, `building`, `deploying`, `succeeded`, `failed`, `cancelled`, `status-unavailable`). Never reports a deployment as `succeeded` merely because config was generated.
  - Requires explicit user confirmation (`confirmed: true`) and server-side gateway credentials for live remote deploys.
- **PostgreSQL Adapter** (`gateway/runtime/postgresAdapter.ts`):
  - Coexists alongside `SqliteDatabaseAdapter` (`node:sqlite`), preserving SQLite as the local development default.
  - Uses `pg` (`Pool`) with server-side `DATABASE_URL`, validates URL format, masks credentials in all UI/log responses, runs transactional migrations (`BEGIN`/`COMMIT` with `ROLLBACK` on failure), enforces destructive SQL confirmation, and detects SQLite-only syntax (`AUTOINCREMENT`, `PRAGMA`, `WITHOUT ROWID`, `sqlite_master`) without silently rewriting user SQL.
- **Production Hardening & Bundle Code-Splitting**:
  - Vite `manualChunks` splits `vendor-codemirror-core`, `vendor-codemirror-langs`, `vendor-react`, and `vendor-icons`, reducing the main app chunk from 1,053 kB to ~277 kB (0 Vite >500 kB chunk warnings).
  - Upgraded `vitest` to `^5.1.2`, resolving all 3 pre-existing `npm audit` advisories (2 critical, 1 moderate -> 0 vulnerabilities).

## 2. Supported Project Types

| Type | Build Targets | Portable ZIP Export | Notes |
| --- | --- | --- | --- |
| `fullstack-react-node` | `fullstack`, `frontend`, `backend` | Full-stack + standalone `npm start` | Independently buildable FE & BE |
| `vite-react` | `frontend` | Source + `index.html` + optional Docker/CI | Bundled with `esbuild` |
| `static-web` | `frontend` | Static assets + optional Nginx Docker | Copied without transpilation |
| `node-api` | `backend` | Backend + standalone `npm start` | Compiled to ESM `server.mjs` |

## 3. Provider Authentication & Environment Setup

All deployment and database credentials live strictly in the local gateway `.env` file (never in browser storage, frontend bundles, AI prompts, or exports):

```env
# Optional deployment providers (server-side gateway only)
VERCEL_TOKEN=
RENDER_API_KEY=
CLOUDFLARE_API_TOKEN=
CLOUDFLARE_ACCOUNT_ID=

# Optional PostgreSQL connection (server-side gateway only)
DATABASE_URL=postgresql://user:password@localhost:5432/nova_app
```

## 4. Security Boundaries & Known Limitations

- **Process Isolation:** Child processes (`buildWorker.ts`, `previewWorker.ts`, `backendWorker.ts`) use `shell: false`, allowlist-only scrubbed env vars, canonical path validation, and symlink/`.env` rejection. They are **not** an OS-level container/VM sandbox.
- **Secret Management:** Persistent encrypted secret vault storage is not implemented in browser storage; deployment credentials are read from server-side gateway `.env` and session-only private env vars are held in memory only and redacted in logs/errors.
- **PostgreSQL Verification:** `PostgresDatabaseAdapter` is verified via automated unit & mocked-pool integration tests (connection validation, credential masking, SQLite incompatibility detection, transactional `BEGIN`/`COMMIT`/`ROLLBACK`, and sample row redaction). No live PostgreSQL server was running in the verification environment.
- **Live Cloud Deployments:** No external Vercel/Render/Cloudflare account tokens were configured in the verification environment; providers were verified via automated adapter tests (mocked HTTP APIs, status polling, cancellation, secret redaction, and manifest generation).
- **Dependency Installation:** Installing arbitrary npm packages runs third-party code when imported by the project runtime; lifecycle scripts remain disabled (`--ignore-scripts`) and explicit user approval is required.

## 5. Commands & Verification

```bash
# Development (web + local gateway)
npm run dev:all

# Typecheck, lint, unit/integration tests, and production build
npm run typecheck
npm run lint
npm test
npm run build

# Real end-to-end smoke tests
npm run smoke:runtime      # Phase 5 local web runtime
npm run smoke:fullstack    # Phase 6 full-stack + SQLite + proxy
npm run smoke:production   # Phase 7 production build + ZIP export + fresh extraction & independent execution
```
