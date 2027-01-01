# Phase 13 Verification Report — NOVA BUILDER

**Date:** 2027-01-01  
**Branch:** `feat/phase13-plugin-runtime-sdk-marketplace`  
**Base:** `origin/main` (`47ad7ffd1d3eeb02d9bbd36ea648bc5f0b70b790`)

---

## 1. Automated Verification Results

| Check | Command | Result | Details |
| --- | --- | --- | --- |
| SDK Typecheck | `npx tsc --noEmit -p packages/nova-plugin-sdk/tsconfig.json` | **PASS** | 0 errors |
| Web & Gateway Typecheck | `npm run typecheck` | **PASS** | 0 errors (`tsconfig.app.json`, `tsconfig.node.json`, `tsconfig.gateway.json`) |
| ESLint | `npm run lint` | **PASS** | 0 errors, 0 warnings |
| Full Test Suite | `npm test` | **PASS** | **44 test files passed, 176 tests passed** (156 baseline + 20 new Phase 13 tests) |
| Production Build | `npm run build` | **PASS** | Web Vite bundle + Gateway `tsc` build succeeded |

---

## 2. Subphase Completion Matrix

| Subphase | Scope | Status |
| --- | --- | --- |
| Baseline Audit | `docs/PHASE-13-BASELINE-AUDIT.md` | **Complete** |
| 13A — Runtime Architecture | `src/core/plugins/runtime/` (8 modules + compatibility + redaction) | **Complete** |
| 13B — Developer SDK | `packages/nova-plugin-sdk/` + `docs/PLUGIN-DEVELOPER-GUIDE.md` | **Complete** |
| 13C — Capability Enforcement | `src/core/plugins/capabilities.ts` + live permission updates in `PluginService` | **Complete** |
| 13D — UI Extensions | `src/core/plugins/uiExtensions.ts` + `PluginUIExtensions.tsx` wired into `WorkspaceView` | **Complete** |
| 13E — Packaging System | `src/core/plugins/packaging/` (`.nova-plugin`, SHA-256, upgrade/rollback) | **Complete** |
| 13F — Marketplace Infrastructure | `src/core/plugins/marketplace/` + `PluginMarketplaceTab.tsx` | **Complete** |
| 13G — Developer Workspace | `PluginDeveloperStudioTab.tsx` integrated into Plugin Studio | **Complete** |
| 13H — Security & Verification | Adversarial tests, full regression suite, security review & docs | **Complete** |

---

## 3. Remaining Limitations

- Web Worker sandbox transport runs in real browsers; automated Vitest tests run under jsdom using the `node:vm` isolated context transport.
- No public remote marketplace server or production publisher signing PKI is operated yet; unsigned packages are always explicitly displayed as `unsigned`.
- Production bundle chunk `dist/assets/index-*.js` is ~564 kB (Vite chunk warning above 500 kB; non-blocking, could be code-split further in a follow-up).


---

## 4. Real Browser Verification (Playwright + headless Chromium)

Run with `npm run test:browser`, which builds the production bundle and serves it with `vite preview`, then drives the real UI in Chromium.

**Result: 4 passed, 0 failed.**

| Test | What it proves |
| --- | --- |
| Developer workspace and marketplace install | Developer Studio "Test in Isolated Runtime" executes in a real `blob:` Web Worker and returns `browser-worker-ok` plus the active project name. The plugin is packaged, published to the Local Development Catalog, installed from the Marketplace tab, run from Installed Plugins, and its "Browser Panel" UI extension appears in the workspace and renders its declarative content. |
| Adversarial plugins in the real Worker | `window`, `document`, `localStorage`, `sessionStorage`, `indexedDB`, `cookieStore`, `caches`, `navigator`, and `location` are `undefined`; host cookie and planted localStorage/sessionStorage secrets are not readable. AI bridge calls without grants are denied and return no keys. Direct `fetch`, `XMLHttpRequest`, `WebSocket`, and `importScripts`, plus bridge fetches to `127.0.0.1` and non-allowlisted hosts, are blocked. `eval`, indirect `eval`, `Function`, async/generator constructors, and constructor-chain access to the worker global throw. `postMessage` is unavailable to plugin code, and an ungranted `storage.set` is denied. |
| Timeout, cancellation, revocation | A synchronous infinite loop is terminated with "exceeded the 5000ms execution timeout and was terminated". Cancel Test reports "Execution was cancelled." Revoking `workspace.metadata.read` on Installed Plugins makes the next command return a capability denial. |
| UI controls | Marketplace filters, search, invalid remote provider rejection, Developer Studio export (`.nova-plugin` download), scaffold, and local catalog publish all respond. |

### Weaknesses found by the browser tests and fixed

1. **The Web Worker bootstrap never started.** The bootstrap source is built inside a TypeScript template literal, so `'"use strict";\n'` emitted a literal newline inside a double-quoted string. Chromium rejected the worker with `Uncaught SyntaxError: Invalid or unexpected token`. The Node `vm` transport was unaffected, which is why unit tests passed. Fixed by emitting an escaped newline.
2. **Constructor-chain escape in the Worker.** The original bootstrap only shadowed dangerous globals as function parameters. Plugin code could still reach the real worker global through `({}).constructor.constructor("return this")()`, and `eval` was not shadowed. The worker now compiles plugin code with the pristine `Function`, then locks down the worker global: network, storage, messaging, and nested-worker APIs are set to `undefined`, and `eval` plus the `Function`, `AsyncFunction`, `GeneratorFunction`, and `AsyncGeneratorFunction` constructors are replaced with throwing functions.
3. **Marketplace install did not start the plugin runtime.** Catalog installation stored the plugin but never activated its sandbox, so running its command failed with "does not have an active isolated runtime" and its UI extension never appeared. Marketplace install/upgrade now activates the runtime.
4. **Runtime commands had no Run behavior in Installed Plugins.** `runtime-handler` commands fell through the Phase 12 action switch and did nothing. They now execute in the isolated runtime and show the result.
5. **No UI to revoke a granted capability.** Installed Plugins now shows a checkbox per declared permission; unchecking it calls `updatePermissions`, which refreshes runtime grants immediately.
6. **Re-enabling a disabled runtime plugin did not restart its sandbox.** Enable now reactivates runtime plugins, and Disable terminates them.

Screenshots: `/workspace/nova-artifacts/phase13/01-developer-studio-runtime.png` through `09-marketplace-controls.png`.
