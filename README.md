# NOVA BUILDER

Self-owned, modular AI application builder with pluggable AI providers, local-first project persistence, and optional deployment connectors.

> **Current Status:** Phases 0–4 merged, and **Phase 5 — Local Runtime Engine, Live Preview & Diagnostics** (isolated child-process web runtime on loopback, live preview iframe, live reload, structured diagnostics, and AI-assisted repair).
- **Phase 7 — Production Build, Portable Export, Deployment Providers & Production Hardening** (`docs/PHASE-7-PRODUCTION-BUILD-DEPLOY.md`): Isolated child-process production builds (`frontend`, `backend`, `fullstack`), standards-compliant portable ZIP export with manifest verification and secret exclusion, server-side Vercel/Render/Cloudflare/Docker Compose providers, PostgreSQL adapter alongside SQLite, Workspace Build/Export/Deploy UI, bundle code-splitting, and 0 `npm audit` vulnerabilities.
- **Phase 6 — Full-Stack Generation & Backend Runtime** (`docs/PHASE-6-FULLSTACK-RUNTIME.md`): Isolated Node.js/TypeScript backend runtime, unified `/api/*` preview proxy, real `node:sqlite` database & transactional migrations, `scrypt` authentication scaffolding, explicit `--ignore-scripts` dependency installation, secret-safe environment config, and full-stack AI repair.

## Core Ownership Principles

- **Portable & User-Owned:** Projects and generated source files live in local-first browser storage (IndexedDB) and can be exported at any time as portable JSON bundles.
- **Pluggable AI via Optional Local Gateway:** Real provider adapters (OpenAI, Anthropic, Google Gemini, Ollama/Local, Generic HTTP) run inside a lightweight Node.js + TypeScript gateway (`gateway/`), keeping API keys out of browser JavaScript and IndexedDB.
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
npm test              # Run all 58 Vitest automated tests (no real API keys needed)
npm run smoke:runtime # Run real child-process local runtime smoke test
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
- [`docs/ROADMAP.md`](docs/ROADMAP.md) — Full 12-phase roadmap (Phase 0 through Phase 11)
