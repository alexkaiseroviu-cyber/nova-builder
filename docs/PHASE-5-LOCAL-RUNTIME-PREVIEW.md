# NOVA BUILDER — Phase 5: Local Runtime Engine, Live Preview & Diagnostics

## 1. Overview
Phase 5 transforms NOVA BUILDER from a code editor with AI generation into a working local development environment where generated web applications run in an isolated local child process, render live inside the Workspace preview panel, automatically reload on edits or AI-applied changes, capture compiler/server/browser diagnostics, and feed runtime errors back into Phase 3's reviewable AI repair workflow.

## 2. Runtime Architecture & Process Boundary
NOVA enforces a strict separation between:
1. **Browser UI Process (React 19 / Vite):** Project storage (IndexedDB), CodeMirror 6 editing, Diff review, Live Preview `<iframe>`, and Diagnostics Console.
2. **Local Gateway Process (`gateway/server.ts` on `127.0.0.1:8787`):** Exposes CORS-protected `/api/runtime/*` HTTP and SSE endpoints and owns `RuntimeManager`.
3. **Managed Child Process (`gateway/runtime/previewWorker.ts`):** Spawned per active project via `child_process.spawn(process.execPath, ..., { shell: false })` with a strictly scrubbed environment and an isolated temporary workspace directory.

### Shared Runtime Core (`src/core/runtime/`)
- `contracts.ts` — Shared typed contracts for lifecycle states, capabilities, diagnostics, logs, SSE events, and project runtime preferences.
- `lifecycle.ts` — Strict state machine (`idle`, `preparing`, `starting`, `running`, `reloading`, `stopping`, `stopped`, `failed`) preventing invalid transitions and duplicate processes.
- `compatibility.ts` — Project compatibility detection, ignored-path rules (`node_modules/`, `dist/`, `.env*`), and config validation rejecting arbitrary commands or env overrides.
- `previewUrl.ts` — Loopback-only preview URL validator rejecting non-`http:` schemes, remote hosts, privileged ports, and URL credentials.
- `diagnostics.ts` — Compiler/server/browser diagnostic normalizer with real `filePath:line:col` extraction, secret redaction, bounded ring buffers, and `buildAIRepairPrompt`.
- `runtimeClient.ts` — Browser HTTP + SSE client for `/api/runtime/*`.

## 3. Supported Project Types
- **`vite-react` (React + TypeScript / JSX / JS / CSS / HTML):** Includes NOVA's built-in `react-web` template and AI-generated React/TS web apps. Uses real `esbuild` inside the child process to bundle TypeScript/TSX/JSX/CSS on the fly and resolve `react` / `react-dom` without silently running `npm install`.
- **`static-web` (HTML / CSS / JS):** Serves plain static web projects with live reload and browser diagnostic capture.
- **Not yet supported:** CLI-only (`blank-ts`) and backend-only (`fullstack-api`) projects without `index.html` are honestly reported as unsupported with clear diagnostic guidance.

## 4. Setup & Execution Instructions
```bash
# Install dependencies
npm install

# Run frontend + local gateway (AI + Local Runtime Engine)
npm run dev:all

# Or run separately:
npm run dev           # Web UI on http://localhost:5173
npm run dev:gateway   # Local Gateway + Runtime Manager on http://127.0.0.1:8787

# Production build & start:
npm run build
npm run start:gateway
```

## 5. Security Boundary & Residual Risks
### Protections Implemented
- **No UI-process execution:** Generated code never runs inside NOVA's main browser or gateway process.
- **Loopback-only binding:** Both the gateway (`127.0.0.1:8787`) and preview workers (`127.0.0.1:<ephemeral>`) bind strictly to loopback.
- **Environment scrubbing (`gateway/runtime/envScrubber.ts`):** Child processes receive an allowlist-only environment; AI provider API keys (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `NVIDIA_API_KEY`, etc.) and gateway secrets are never inherited.
- **Workspace containment (`gateway/runtime/workspaceMaterializer.ts`):** Uses canonical `validateRelativeFilePath`, verifies resolved paths stay inside the project's temp root, rejects symlinks and `.env*` files, and removes temp directories on stop/project-delete/shutdown.
- **No silent installs or script execution:** `shell: false` always; `package.json` lifecycle hooks (`preinstall`, `postinstall`, etc.) and arbitrary scripts are never executed.
- **Preview & diagnostic origin checks:** `/api/runtime/*` enforces strict CORS `allowedOrigins`; browser `postMessage` diagnostics require both matching loopback origin and per-runtime random `previewToken`.

### Residual Risks (Honest Assessment)
- This is a **managed OS child-process runtime**, **not** an OS-level container, VM, or seccomp/AppArmor sandbox.
- Browser-side code executes inside a sandboxed `<iframe>` (`allow-scripts allow-forms allow-modals allow-popups allow-same-origin`) on a separate loopback origin, which isolates it from NOVA's IndexedDB/origin, but malicious client JavaScript can still consume browser CPU/memory or make network requests allowed by the browser.
- Future phases can swap in a containerized (Docker/Podman) or microVM runtime adapter behind the same `RuntimeManager` contract without changing Workspace UI or storage.

## 6. Preview, Diagnostics & AI Repair Workflow
- **Live Preview (`LivePreviewPanel.tsx`):** Run / Stop / Restart / Reload controls, Desktop / Mobile (390px) / Full viewport presets, Open-in-New-Tab fallback, and honest offline-gateway guidance.
- **Live Reload:** Saving in CodeMirror, file/folder CRUD, and Phase 3 AI apply/rollback automatically call `/api/runtime/sync`, updating the materialized workspace and broadcasting an SSE reload to connected preview iframes.
- **Diagnostics & Console (`DiagnosticsConsolePanel.tsx`):** Captures real `esbuild`/TypeScript compilation errors, server stdout/stderr, lifecycle errors, and browser `window.onerror` / `unhandledrejection` / `console.error` events with severity filters, copy, clear, and click-to-jump into CodeMirror.
- **AI-Assisted Repair:** Clicking **Fix with AI** packages selected diagnostics via `buildAIRepairPrompt` and loads them into Phase 3's `GenerationPanel`. Fixes are **never auto-applied**—users always review the diff and explicitly click Apply (with full generation history and rollback preserved).

## 7. Testing & Smoke Test Commands
```bash
npm run typecheck     # Type-check web + gateway
npm run lint          # ESLint across src/ and gateway/
npm test              # Run all 58 automated tests (17 test suites)
npm run build         # Production build (dist/ + dist-gateway/)
npm run smoke:runtime # Real child-process runtime end-to-end smoke test
```

## 8. Known Limitations & Future Runtime Adapters
- External npm packages beyond pre-bundled `react` / `react-dom` are not silently installed; an explicit user-approved dependency installation flow is planned.
- Full-stack Node API servers and database runtimes are deferred to Phase 6.
- Container/VM-isolated runtime adapters are deferred to later security hardening phases.
