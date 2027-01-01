# Phase 13 Baseline Audit — NOVA BUILDER Plugin Platform

**Audit Date:** 2027-01-01  
**Repository:** `alexkaiseroviu-cyber/nova-builder`  
**Baseline Branch / Commit:** `origin/main` @ `47ad7ffd1d3eeb02d9bbd36ea648bc5f0b70b790` (PR #15: `feat(phase12): add Plugin Platform Foundation`)  
**Implementation Branch:** `feat/phase13-plugin-runtime-sdk-marketplace`

---

## 1. Verified Baseline State

### Automated Checks on `origin/main` (`47ad7ff`)
- `npm run typecheck` (Web + Gateway): **PASS**
- `npm run lint` (`eslint .`): **PASS** (0 errors, 0 warnings)
- `npm test` (`vitest run`): **PASS** — **40 test files, 156 tests passing**
- `npm run build` (Web Vite build + Gateway `tsc`): **PASS**

### CI & Dependencies
- **CI Workflow:** `.github/workflows/ci.yml` runs on `push` (`main`, `feat/**`) and `pull_request` (`main`) with Node 24: `npm ci`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`.
- **Toolchain:** TypeScript `5.8.3` (strict mode, `@typescript-eslint/no-explicit-any: "error"`), React `19.1.0`, Vite `6.3.3`, Vitest `5.1.2`, `jsdom` `26.1.0`, `fake-indexeddb` `6.0.0`, `lucide-react` `0.511.0`.
- **Zero-bloat posture:** No unnecessary third-party runtime dependencies; Web Crypto API and standard browser/Node primitives are available.

---

## 2. Phase 12 Implemented Plugin Platform Inventory

| Module | Path | Current Responsibility |
| --- | --- | --- |
| Contracts | `src/core/plugins/contracts.ts` | `NOVA_PLUGIN_MANIFEST_VERSION = 1`, 3 permissions (`workspace.files.write`, `clipboard.write`, `external.open`), 3 fixed declarative command actions (`create-file`, `copy-text`, `open-url`), `PluginManifest`, `InstalledPlugin`, permission helper functions. |
| Manifest Validator | `src/core/plugins/manifestValidator.ts` | Validates Manifest v1 schema, size limit (256 KB), plugin ID / command ID / semver patterns, HTTPS-only URLs without credentials, `isSafePluginFilePath` (rejects traversal, absolute paths, `.env*`, `.git`, `node_modules`, `.nova-data`), command action bounds, and undeclared permission checks. |
| Registry | `src/core/plugins/pluginRegistry.ts` | In-memory `PluginRegistry` with `DuplicatePluginError`, validation on registration, defensive `structuredClone`, sorted listing. |
| Service | `src/core/plugins/pluginService.ts` | `PluginService` wrapping `PluginRegistry` and `NovaStorageAdapter`: `listInstalled`, `install`, `setEnabled`, `uninstall`. |
| Storage | `src/core/storage/storageAdapter.ts`, `indexedDbAdapter.ts`, `memoryAdapter.ts` | `PluginStorageAdapter` (`listPlugins`, `getPlugin`, `savePlugin`, `deletePlugin`) backed by IndexedDB object store `plugins` and in-memory adapter for tests. |
| UI | `src/components/plugins/PluginsView.tsx` | Plugin Studio view: install via JSON manifest paste/upload or bundled quickstart sample, explicit permission approval checkboxes, enable/disable/uninstall, execute the 3 declarative host actions against the active project. |
| App Wiring | `src/state/AppContext.tsx`, `src/state/appServices.ts`, `src/App.tsx`, `src/components/layout/TopNav.tsx` | Exposes `plugins`, `installPlugin`, `setPluginEnabled`, `uninstallPlugin` in `AppContext` and adds the `Plugins` navigation tab. |
| Sample & Tests | `examples/plugins/nova-quickstart-kit.nova-plugin.json`, `src/test/plugins.test.tsx` | Sample Manifest v1 plugin and unit/persistence/UI tests for Phase 12. |

---

## 3. Existing Interfaces Suitable for Extension

1. **`PluginManifest` & `validatePluginManifest`**: Can be extended to support Manifest v2 (optional executable `entry`, granular `capabilities`, `sdkVersion`, `events`, `uiExtensions`, `networkAllowlist`, `category`, `publisher`) while preserving full backward compatibility with Manifest v1.
2. **`PluginService` & `PluginRegistry`**: Can be extended with live permission updates (`updatePermissions`), versioned upgrade/rollback history, and runtime coordination hooks without creating a duplicate registry.
3. **`NovaStorageAdapter` (`IndexedDbAdapter` / `MemoryAdapter`)**: Can be extended with plugin-scoped key-value storage (`pluginStorage`) and plugin version backup snapshots (`pluginBackups`) cleanly via an IndexedDB schema upgrade and matching `MemoryAdapter` maps.
4. **`PluginsView` & `WorkspaceView`**: `PluginsView` can evolve into a tabbed Plugin Studio (Installed, Marketplace, Developer Studio, Import) while `WorkspaceView` can host controlled UI extension points (toolbar commands and safe declarative panels/inspectors).

---

## 4. Identified Security Weaknesses & Architectural Limitations in Phase 12

1. **No Isolated Execution Runtime**: Phase 12 intentionally supports only 3 static declarative actions (`create-file`, `copy-text`, `open-url`). There is no isolated sandbox (Web Worker / isolated VM context), no lifecycle manager, no execution timeout/cancellation, and no resource quotas.
2. **Coarse-Grained Static Permissions**: Only 3 permissions exist, checked at install/command dispatch time. There is no granular capability catalog covering workspace metadata, file modification, editor panels/commands, AI requests/models, plugin-scoped storage, allowlisted HTTPS network access, UI contributions, or application events, and no runtime grant invalidation on permission changes.
3. **No Developer SDK or Version Compatibility System**: Third-party developers have no typed SDK (`packages/nova-plugin-sdk`), no semver SDK compatibility enforcement, and no plugin test helpers.
4. **No Controlled UI Extension Points**: Plugins cannot contribute editor panels, workspace tools, toolbar commands, context menus, or property inspectors to the workspace.
5. **No Standardized Packaging or Integrity Verification**: Plugins are raw JSON manifests with no `.nova-plugin` package envelope, no SHA-256 integrity hashing, no executable/path rejection across assets, no upgrade/rollback mechanism, and no signature/trust status model.
6. **No Marketplace Provider Architecture**: There is no catalog contract, search/category/update discovery, local dev catalog, or pluggable remote provider interface.
7. **No Integrated Plugin Developer Workflow**: Developers cannot scaffold, validate, test in an isolated runtime, inspect redacted logs, and package/export plugins inside NOVA BUILDER.
8. **No Sensitive Data Redaction or Cross-Plugin / Cross-Project Isolation Tests**: Because plugins had no persistent storage or runtime logging yet, there are no automated adversarial tests proving isolation across plugins, across projects, or against secret/token/network exfiltration.

---

## 5. Phase 13 Strategy

Phase 13 will build directly upon the Phase 12 foundation in strict subphase order (13A Runtime Architecture → 13B Developer SDK → 13C Capability Enforcement → 13D UI Extensions → 13E Packaging System → 13F Marketplace Infrastructure → 13G Developer Workspace → 13H Security & Release Verification), maintaining 100% backward compatibility with Phase 12 Manifest v1 plugins and existing tests.
