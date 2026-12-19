# NOVA BUILDER

Self-owned, modular AI application builder with pluggable AI providers, local-first project persistence, and optional deployment connectors.

> **Current Status:** Phase 0 (Repository Audit & Architecture) and Phase 1 (Platform Foundation) are complete and verified.

## Core Ownership Principles

- **Portable & User-Owned:** Projects and generated source files live in local-first browser storage (IndexedDB) and can be exported at any time as portable JSON bundles.
- **Pluggable AI:** AI providers are isolated behind typed `AIProviderAdapter` contracts and registered through `AIProviderRegistry` (no single-vendor coupling).
- **Optional Hosting:** Deployment targets are optional connectors registered through `DeploymentConnectorRegistry`. Self-hosted/portable export is a first-class target.
- **Honest Capabilities:** Phase 1 registers typed AI and deployment contracts without faking live AI responses or cloud deployments.

## Technology Stack

- **UI & Build:** React 19 + TypeScript (strict) + Vite 6 + Tailwind CSS v4 + Lucide Icons
- **Persistence:** IndexedDB (`IndexedDBStorageAdapter`) behind an explicit `NovaStorageAdapter` interface, with `MemoryStorageAdapter` for deterministic testing and fallback
- **Quality & Testing:** Vitest + React Testing Library + `fake-indexeddb` + jsdom + ESLint 9 (flat config) + `tsc --noEmit`
- **CI:** GitHub Actions (`.github/workflows/ci.yml`)

## Setup & Commands

Requires Node.js 20+ (verified on Node 24.22 / npm 11.21) and npm.

```bash
# Install dependencies
npm install

# Start local development server
npm run dev

# Type-check (strict mode)
npm run typecheck

# Lint (ESLint flat config)
npm run lint

# Run automated unit, persistence, and UI tests
npm test

# Build production bundle (runs typecheck + vite build)
npm run build

# Preview production build locally
npm run preview
```

## What Works Today (Phase 1)

- **Projects Dashboard:** Create projects from starter templates (`React Web App`, `Blank TypeScript App`, `Full-Stack API Starter`), search and filter projects, open into workspace, rename, and delete with explicit confirmation.
- **Local-First Persistence:** Projects, files, edits, and platform settings persist in browser IndexedDB across reloads.
- **Workspace Foundation:** Interactive project file tree (browse, create, rename, delete files with confirmation), line-numbered code editor with dirty tracking and `Ctrl/Cmd+S` save, portable JSON project export, and an honest AI/Deployment contracts status panel.
- **Settings Foundation:** Configure default AI provider, preferred model identifier, local inference endpoint, default deployment connector, and editor font size; inspect storage backend diagnostics and live registry capability reports.
- **Typed Integration Registries:** `AIProviderRegistry` (OpenAI, Anthropic, Google Gemini, Ollama/Local, Generic HTTP) and `DeploymentConnectorRegistry` (Self-Hosted/Export, Vercel, Netlify, Cloudflare).

## Documentation

- [`docs/PHASE-0-AUDIT.md`](docs/PHASE-0-AUDIT.md) — Initial repository audit and infrastructure decisions
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — Modular monolith architecture, boundaries, and contracts
- [`docs/PHASE-1-IMPLEMENTATION.md`](docs/PHASE-1-IMPLEMENTATION.md) — Detailed Phase 1 implementation record, tests, and known limitations
- [`docs/ROADMAP.md`](docs/ROADMAP.md) — Full 12-phase roadmap (Phase 0 through Phase 11) and current status
