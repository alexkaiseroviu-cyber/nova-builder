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

- **Projects & Files:** Persisted locally in IndexedDB (`nova-builder-db`, schema v2 — `projects`, `settings`, and `generations` stores) via `IndexedDBStorageAdapter`. All persistence goes through `NovaStorageAdapter`.
- **Settings:** Only non-secret configuration (selected provider, model, endpoint URLs, timeout, Generic HTTP non-secret mapping, editor font size) is stored in IndexedDB.

## 4. Shared AI Error & Streaming Contracts

- **10 Normalized Error Categories (`NovaProviderErrorCategory`):** `configuration_error`, `missing_credential`, `authentication_error`, `rate_limit`, `provider_unavailable`, `timeout`, `invalid_request`, `model_unavailable`, `streaming_error`, `unknown_provider_error`.
- **Normalized Stream Union (`NovaStreamEvent`):** `start` → `delta`* → `done` | `error`.

## Phase 5 — Local Runtime Engine, Live Preview & Diagnostics

- **Process Boundary:** Generated web applications never run inside NOVA's browser UI process or directly inside the gateway process. `RuntimeManager` (`gateway/runtime/runtimeManager.ts`) materializes project files into a per-project temporary workspace and spawns a dedicated Node.js child process (`gateway/runtime/previewWorker.ts`) with `shell: false` and an allowlist-only scrubbed environment (`gateway/runtime/envScrubber.ts`).
- **Shared Runtime Core (`src/core/runtime/`):** Strict lifecycle state machine (`lifecycle.ts`), project compatibility detection & config validation (`compatibility.ts`), loopback-only preview URL validation (`previewUrl.ts`), secret-redacting diagnostic normalization & AI repair prompt builder (`diagnostics.ts`), and browser HTTP/SSE `RuntimeClient` (`runtimeClient.ts`).
- **Workspace Integration:** `LivePreviewPanel.tsx` renders the real running application in a sandboxed `<iframe>` with responsive viewport presets and live reload; `DiagnosticsConsolePanel.tsx` surfaces compiler/server/browser diagnostics with click-to-jump into CodeMirror and one-click **"Fix with AI"** wired into Phase 3's reviewable diff pipeline.
