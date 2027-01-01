# Phase 13 Security Review — NOVA BUILDER Plugin Platform

**Review Date:** 2027-01-01  
**Scope:** Plugin Runtime Engine, Capability Enforcement, Sandboxing, Packaging Integrity, Marketplace Providers, and UI Extension Framework.

---

## 1. Threat Model & Attack Surfaces

| Attack Surface | Threat | Mitigation Implemented | Verification Evidence |
| --- | --- | --- | --- |
| Untrusted Plugin JS Execution | Access to host secrets, API keys, auth tokens, `process.env`, `localStorage`, `document`, `fs`, or `eval`/`Function` sandbox escape | Dedicated Web Worker with shadowed globals in browser; null-prototype `node:vm` context with `codeGeneration: { strings: false, wasm: false }` in Node/Vitest; structured-clone RPC only. | `src/test/pluginSecurity.test.ts` ("blocks access to process, env, require, fetch, DOM, localStorage, and eval/Function escape") |
| Permission Escalation | Plugin invokes host APIs without granted capability or after user revokes permission | Every host RPC checks `CapabilityEnforcer.check()` at execution time. `PluginService.updatePermissions()` immediately syncs and invalidates active runtime grants. | `src/test/pluginSecurity.test.ts` & `src/test/pluginRuntime.test.ts` ("immediately invalidates runtime grants when permissions are revoked") |
| Cross-Plugin Data Leakage | Plugin B reads or overwrites Plugin A's persistent storage | `PluginHostContext` binds storage operations to `this.pluginId` (composite key `${pluginId}::${storageKey}`), ignoring any caller-supplied plugin identifier. | `src/test/pluginSecurity.test.ts` ("enforces strict cross-plugin storage isolation") |
| Cross-Project Data Leakage | Plugin accesses files or metadata from another project | `PluginHostContext` binds workspace operations to `activeProjectId` and rejects cross-project `projectId` arguments. | `src/test/pluginSecurity.test.ts` ("enforces cross-project isolation") |
| Path Traversal & Secret Files | Plugin writes/modifies `../`, absolute paths, `.env*`, `.git`, `node_modules`, or `.nova-data` | `validateSafeWorkspacePath()` & `isSafePluginFilePath()` enforce strict project-relative segments and strip restricted paths from metadata. | `src/test/pluginSecurity.test.ts` ("blocks path traversal and restricted files") |
| SSRF & Network Exfiltration | Plugin fetches `http://`, unallowlisted hosts, localhost/private IPs (`127.0.0.1`, `169.254.169.254`), or leaks auth headers | `validateAllowlistedHttpsUrl()` enforces HTTPS-only, public hosts, explicit `networkAllowlist` prefix matching, `credentials: "omit"`, and strips `Authorization`/`Cookie`/`X-Api-Key`. | `src/test/pluginSecurity.test.ts` ("enforces HTTPS allowlist, blocks SSRF private IPs, strips auth headers") |
| CPU / Resource Exhaustion | Infinite loops, hanging promises, oversized storage writes, or concurrent execution floods | V8 CPU timeout + wall-clock timer + `worker.terminate()` on timeout/cancellation; `PluginResourceManager` enforces concurrency (3) and storage entry/key quotas. | `src/test/pluginRuntime.test.ts` ("terminates synchronous infinite loops", "supports execution cancellation") |
| UI XSS / DOM Takeover | Plugin injects raw HTML or `<script>` / `onerror` payloads into workspace UI | UI extensions use a strict declarative `PluginUIBlock` schema rendered exclusively as React text nodes (zero `dangerouslySetInnerHTML`). | `src/test/pluginSdkAndUi.test.tsx` ("renders controlled declarative plugin UI blocks safely without executing injected HTML") |
| Tampered / Malicious Packages | Modified `.nova-plugin` code/assets, path traversal in assets, native binaries (`.exe`, `.sh`, `.dll`, `.wasm`), or spoofed trust | Deterministic SHA-256 verification across manifest, entry, assets, and package digest; forbidden executable extension list; unsigned packages always marked `unsigned`. | `src/test/pluginPackagingMarketplace.test.ts` ("rejects tampered packages, path traversal assets, unsupported executables") |
| Sensitive Log / Event Leakage | Secrets or tokens written to plugin logs or broadcast in events | `redactSensitiveText()` and `redactSensitiveValue()` redact bearer tokens, API keys, and sensitive keys before storage or delivery. | `src/test/pluginSecurity.test.ts` ("redacts secrets in logs", "redacts sensitive fields in events") |

---

## 2. Known Limitations & Honest Security Posture

1. **No Independent External Penetration Test Yet:** Adversarial unit tests cover the primary attack vectors above, but NOVA BUILDER does not claim complete sandbox invulnerability without independent external security review.
2. **Browser Web Worker transport is now tested in Chromium:** `npm run test:browser` runs Playwright against the production preview in headless Chromium. Those tests found two real Worker defects, both fixed: the bootstrap failed to parse because of an unescaped newline, and plugin code could escape parameter shadowing through the `Function` constructor chain. After the fix, the adversarial browser tests confirm host globals, storage, cookies, direct network APIs, dynamic code generation, and `postMessage` are unavailable inside the Worker. WebKit and Firefox have not been tested.
3. **No Trusted Publisher Public-Key Infrastructure (PKI) Yet:** Cryptographic signature verification (`ECDSA-P256`) is implemented in `packageCrypto.ts`, but no production root keyring is bundled. Consequently, unsigned packages are always labeled `unsigned` and signed packages without a configured trusted key are labeled `unverified-signature`.
4. **No Public Remote Marketplace Backend:** `RemoteCatalogProvider` is a provider-independent HTTPS client adapter; no public marketplace server is operated by NOVA BUILDER yet.

---

## 3. Release-Blocking Findings

**Unresolved release-blocking security findings:** None.


---

## 4. Browser Adversarial Evidence (Chromium)

Playwright + headless Chromium against `vite preview` of the production build: **4 passed, 0 failed**.

- Host origin `window`, `document`, `localStorage`, `sessionStorage`, `indexedDB`, cookies: unreachable from plugin code.
- AI provider keys / auth tokens: not reachable; ungranted AI bridge calls are denied.
- `fetch`, `XMLHttpRequest`, `WebSocket`, `importScripts`: disabled on the worker global; bridge network calls without `network.https.fetch` are denied.
- `eval`, `Function`, and constructor-chain escapes: throw "disabled inside the NOVA plugin sandbox".
- Spoofed host messages: plugin code cannot call `postMessage`; ungranted storage RPC through the bridge is denied.
- Infinite loop: terminated by the 5000 ms timeout. Cancellation: "Execution was cancelled." Revocation: next command is denied.

Residual limitations: dynamic `import()` is not separately disabled (a worker can only import script modules, and the locked-down globals still apply to imported code); only Chromium was tested; no independent external penetration test has been performed.
