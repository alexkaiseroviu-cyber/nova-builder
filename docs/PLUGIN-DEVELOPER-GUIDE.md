# NOVA BUILDER Plugin Developer Guide

**SDK Package:** `packages/nova-plugin-sdk/` (`@nova-builder/plugin-sdk`, v1.0.0)  
**Supported Manifests:** Manifest v1 (Phase 12 declarative) and Manifest v2 (Phase 13 runtime + SDK)

---

## 1. Installation & Setup

The official typed SDK lives in `packages/nova-plugin-sdk/`. Import types and helpers directly in TypeScript:

```ts
import {
  defineNovaPlugin,
  registerCommand,
  registerPanel,
  registerAction,
  subscribeToEvent,
  getWorkspaceContext,
  createPluginLogger,
} from "@nova-builder/plugin-sdk";
```

To typecheck the SDK standalone:

```bash
npx tsc --noEmit -p packages/nova-plugin-sdk/tsconfig.json
```

---

## 2. Writing a Manifest v2 Plugin

Every plugin declares its identity, required `sdkVersion` range, granular `permissions`, and `commands`:

```json
{
  "manifestVersion": 2,
  "id": "org.example.workspace-inspector",
  "name": "Workspace Inspector",
  "version": "1.0.0",
  "description": "Inspects project metadata inside NOVA BUILDER.",
  "author": "Your Name",
  "sdkVersion": "^1.0.0",
  "entry": "index.js",
  "category": "developer-tools",
  "permissions": [
    "workspace.metadata.read",
    "editor.commands.register",
    "editor.panels.register"
  ],
  "commands": [
    {
      "id": "inspect-workspace",
      "name": "Inspect Workspace",
      "description": "Reads safe project metadata.",
      "action": { "type": "runtime-handler", "handler": "inspect-workspace" }
    }
  ]
}
```

### Entry Point (`index.js`)

Your entry code runs inside NOVA's isolated sandbox with only the frozen `nova` RPC bridge exposed:

```js
exports.activate = async function activate(nova) {
  await nova.log("info", "Workspace Inspector activated");

  nova.registerCommand("inspect-workspace", async () => {
    const meta = await nova.workspace.getMetadata();
    return { project: meta?.name ?? null, files: meta?.filePaths.length ?? 0 };
  });

  await nova.ui.register({
    id: "inspector-panel",
    point: "project-inspector",
    title: "Workspace Inspector",
    blocks: [
      { type: "heading", text: "Active Project" },
      { type: "action-button", label: "Inspect Now", commandId: "inspect-workspace" }
    ]
  });
};
```

---

## 3. Granular Capabilities

| Capability | Category | Risk | Purpose |
| --- | --- | --- | --- |
| `workspace.metadata.read` | Workspace | Low | Read active project name, template, and safe file list |
| `workspace.files.create` / `workspace.files.write` | Workspace | Medium | Create new safe project-relative files |
| `workspace.files.modify` | Workspace | High | Modify existing safe project-relative files |
| `editor.panels.register` | Editor | Low | Register declarative panels, inspectors, and workspace tools |
| `editor.commands.register` | Editor | Medium | Register and execute sandboxed plugin commands |
| `ai.generation.request` | AI | High | Request AI generation via NOVA host bridge (no key access) |
| `ai.models.read` | AI | Low | Read non-sensitive configured model metadata |
| `storage.plugin.rw` | Storage | Low | Store quota-bounded persistent plugin-owned KV data |
| `network.https.fetch` | Network | High | Fetch explicitly allowlisted public HTTPS endpoints |
| `ui.toolbar.register` | UI | Low | Add controlled workspace toolbar buttons |
| `ui.contextMenu.register` | UI | Low | Add controlled contextual menu actions |
| `events.subscribe` | Events | Low | Subscribe to declared approved application events |

---

## 4. Testing Plugins

### Unit Testing with the SDK Harness

Use `createTestPluginHost()` from `@nova-builder/plugin-sdk` to unit test your plugin logic and verify capability enforcement before packaging.

### Interactive Testing in Plugin Developer Studio

Open **Plugins → Developer Studio** inside NOVA BUILDER to:
1. Edit manifest metadata, capabilities, and sandboxed `index.js` code.
2. Click **Test in Isolated Runtime** to run your plugin inside `PluginRuntime` and inspect redacted execution logs.
3. Click **Scaffold in Project** to write `nova-plugin.json` and `index.js` into the active project.

---

## 5. Packaging & Distribution (`.nova-plugin`)

Click **Validate & Package** in Developer Studio (or call `createPluginPackage()`) to generate a `.nova-plugin` envelope containing:
- Validated Manifest v1/v2
- SDK compatibility range
- Entry code and safe text assets (executables like `.exe`, `.sh`, `.dll`, `.wasm` and traversal paths are rejected)
- Deterministic SHA-256 integrity digests (`manifestSha256`, `entrySha256`, `assetSha256`, `packageSha256`)
- Optional cryptographic signature metadata (unsigned packages are always marked `unsigned`, never `verified`)

Click **Export .nova-plugin** to download the package or **Publish to Local Catalog** to test installation and upgrades in the Marketplace tab.

---

## 6. Debugging Tips

- All `nova.log()` output is captured in the runtime log buffer with sensitive credentials automatically redacted.
- If a capability is denied at runtime, check that it is declared in `manifest.permissions` **and** actively granted in Installed Plugins.
- If your command times out, check for synchronous loops or unresolved promises exceeding `executionTimeoutMs` (default 5000 ms).
