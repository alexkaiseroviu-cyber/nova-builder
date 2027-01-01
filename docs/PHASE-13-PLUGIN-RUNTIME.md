# Phase 13 — NOVA BUILDER Plugin Runtime Architecture

## Overview

Phase 13 extends the Phase 12 Plugin Platform Foundation (`47ad7ff`) with an isolated execution runtime, granular capability model, official TypeScript SDK (`@nova-builder/plugin-sdk`), controlled UI extension points, `.nova-plugin` packaging with SHA-256 integrity, provider-independent marketplace infrastructure, and an integrated Plugin Developer Studio.

All Phase 12 Manifest v1 plugins remain 100% backward compatible. Explicit migration to Manifest v2 is provided by `migrateManifestV1ToV2()`.

---

## Core Modules

| Module | Path | Responsibility |
| --- | --- | --- |
| Contracts | `src/core/plugins/contracts.ts` | Manifest v1 & v2 schemas, 15 capability IDs, approved event names, UI extension point types, storage/backup records. |
| Capabilities | `src/core/plugins/capabilities.ts` | Unified `CAPABILITY_CATALOG` with category, risk classification, policy validators, SSRF/private-IP blocking, and live `CapabilityEnforcer`. |
| Compatibility | `src/core/plugins/compatibility.ts` | Semver parsing, comparison, and `checkSdkCompatibility()` range enforcement. |
| Redaction | `src/core/plugins/redaction.ts` | Redacts bearer tokens, API keys, passwords, and sensitive object keys in plugin logs, errors, and events. |
| Runtime Coordinator | `src/core/plugins/runtime/pluginRuntime.ts` | Coordinates lifecycle, sandbox activation/deactivation, command execution, event bus, UI contributions, and shutdown. |
| Execution Host | `src/core/plugins/runtime/pluginExecutionHost.ts` | Manages per-plugin isolated sandbox instances, RPC bridging, cancellation, and forced termination. |
| Sandbox Boundary | `src/core/plugins/runtime/pluginSandbox.ts` | Dedicated Web Worker transport in browsers and isolated `node:vm` context (`codeGeneration: { strings: false, wasm: false }`, CPU timeout) in Node/Vitest. |
| Host Context | `src/core/plugins/runtime/pluginContext.ts` | Capability-enforcing host RPC dispatcher scoped strictly to `(pluginId, activeProjectId)`. |
| Lifecycle Manager | `src/core/plugins/runtime/pluginLifecycle.ts` | Strict state machine: `unloaded` → `initializing` → `active` → `deactivating` → `unloaded` / `faulted` / `terminated`. |
| Event Bus | `src/core/plugins/runtime/pluginEventBus.ts` | Capability-gated pub/sub with both subscribe-time and dispatch-time authorization and payload redaction. |
| Resource Manager | `src/core/plugins/runtime/pluginResourceManager.ts` | Enforces execution timeouts, max concurrent executions, storage quotas, and `AbortController` cancellation. |
| UI Extensions | `src/core/plugins/uiExtensions.ts`, `src/components/plugins/PluginUIExtensions.tsx` | Controlled declarative UI block renderer (no raw HTML injection) for toolbar commands and workspace panels. |
| Packaging | `src/core/plugins/packaging/` | `.nova-plugin` creation, SHA-256 integrity hashing, executable/path rejection, signature trust classification, upgrade & rollback. |
| Marketplace | `src/core/plugins/marketplace/` | Provider-independent `MarketplaceProvider` interface, `LocalCatalogProvider`, `RemoteCatalogProvider`, and `MarketplaceService`. |

---

## Execution Isolation Model

Third-party plugin code never executes in the privileged host process:

1. **Browser:** Runs inside a dedicated **Web Worker** (`WebWorkerSandbox`) whose bootstrap shadows dangerous globals (`fetch`, `XMLHttpRequest`, `WebSocket`, `importScripts`, `indexedDB`, `caches`, `localStorage`, `sessionStorage`, `window`, `document`, `navigator`, `location`, `process`, `require`). All host actions pass through structured-clone `postMessage` JSON-RPC validated by `PluginHostContext` and `CapabilityEnforcer`. Timeouts and cancellations invoke `worker.terminate()`.
2. **Node / Vitest:** Runs inside an isolated **V8 `node:vm` context** (`NodeVmSandbox`) created with a null-prototype global object, `codeGeneration: { strings: false, wasm: false }` (blocking `eval` and `Function` constructor escapes), and V8 script `timeout` enforcement for synchronous infinite loops.

---

## Persistence & Storage (IndexedDB v4)

`IndexedDBStorageAdapter` (schema v4) and `MemoryStorageAdapter` store:
- `plugins`: installed plugin manifests, grants, source metadata, package digests, trust status, and optional runtime entry code.
- `pluginStorage`: plugin-scoped key-value data keyed by `${pluginId}::${storageKey}`, strictly isolated per plugin.
- `pluginBackups`: previous version snapshots created automatically on `upgrade()` to support `rollback()`.
