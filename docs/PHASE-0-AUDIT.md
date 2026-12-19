# Phase 0 — Repository Audit & Architecture Decisions

**Repository:** `https://github.com/alexkaiseroviu-cyber/nova-builder`  
**Audited Base Commit:** `5dfee1274bdc0490df7480afe917a81d4aa659ee` (`main`, "Initial commit")  
**Audit Date:** December 18, 2026

## 1. Initial Repository State

Inspection of the repository and Git history confirmed:

- **Branches:** Only `main` existed remotely and locally.
- **Commit History:** 1 commit (`5dfee12`) authored by Alex Kaiser.
- **Existing Files:**
  - `.gitignore` (standard Node/Vite/Next/coverage ignore rules)
  - `README.md` (2-line project tagline)
- **Missing Infrastructure:**
  - No `package.json`, lockfile, TypeScript configuration, bundler, linter, or test runner
  - No source code, UI shell, storage layer, or integration contracts
  - No CI workflow or architecture documentation

## 2. Architecture & Stack Selection

To satisfy the modular monolith principle, zero vendor lock-in, offline-capable local-first persistence, and fast iteration across Phases 1–11, the following stack was selected:

| Concern | Selected Technology | Rationale |
| --- | --- | --- |
| Language | TypeScript 5.8 (`strict: true`, `noUncheckedIndexedAccess: true`) | Strong compile-time contracts for project models, storage, AI providers, and deployment connectors. |
| UI Framework | React 19 + Vite 6 | Fast browser-native SPA without mandatory server lock-in; easy to pair with an optional local or remote backend in Phases 5–6. |
| Styling | Tailwind CSS v4 (`@tailwindcss/vite`) + `lucide-react` | Utility-first styling with crisp studio-grade dark UI and minimal CSS overhead. |
| Local Persistence | Browser IndexedDB behind `NovaStorageAdapter` | Real client-side persistence across reloads with structured object stores (`projects`, `settings`). Server persistence can later implement the same interface without rewriting services or UI. |
| Testing | Vitest + React Testing Library + `fake-indexeddb` + `jsdom` | Fast, deterministic unit, IndexedDB persistence, and UI workflow tests in Node CI. |
| Linting & CI | ESLint 9 (flat config, `typescript-eslint`, `react-hooks`, `react-refresh`) + GitHub Actions | Enforces strict typing (`no-explicit-any`) and automated verification on every push/PR. |

### Why Vite + React instead of Next.js for Phase 1?

Next.js adds server-side runtime coupling and routing complexity that is not required in Phase 1 and can complicate self-owned local/offline execution. Starting with a Vite + React modular monolith keeps core domain logic (`src/core/`) completely framework-agnostic so an optional Node/local runtime backend can be attached cleanly in Phases 5–6.

## 3. Defined Core Boundaries

- `src/core/projects/` — Domain models, strict path/name validation, starter templates, and `ProjectService`.
- `src/core/storage/` — Storage interfaces (`ProjectStorageAdapter`, `SettingsStorageAdapter`), `IndexedDBStorageAdapter`, and `MemoryStorageAdapter`.
- `src/core/settings/` — Application preference models and `SettingsService`.
- `src/core/ai/` — Provider-agnostic `AIProviderAdapter` contracts, `AIProviderRegistry`, and Phase 1 contract descriptors.
- `src/core/deployment/` — Host-agnostic `DeploymentConnector` contracts, `DeploymentConnectorRegistry`, and Phase 1 connector descriptors.
- `src/state/` — React context wiring with dependency injection (`createAppServices`) so UI tests and future backends can swap storage/adapters cleanly.
- `src/components/` — Modular UI components organized by domain (`common/`, `layout/`, `dashboard/`, `workspace/`, `settings/`).
