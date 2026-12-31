# NOVA BUILDER — Phase 12: Plugin Platform Foundation

## Objective

Introduce a first-party extension system without weakening the existing project, runtime, or gateway security boundaries.

## Delivered foundation

- **Versioned manifest contract:** `src/core/plugins/contracts.ts` defines NOVA Plugin Manifest v1, typed commands, installed-plugin records, and the permission vocabulary.
- **Strict manifest validation:** `manifestValidator.ts` enforces bounded manifest and command sizes, semantic versions, unique IDs, supported action types, HTTPS-only links, and protected-path rejection for generated files.
- **Plugin registry and lifecycle:** `PluginRegistry` and `PluginService` provide registration, IndexedDB-backed installation, enable/disable, permission consent, listing, and uninstall behavior.
- **Persistent installation state:** `NovaStorageAdapter` now stores installed plugins. IndexedDB advances to schema v3 with a dedicated `plugins` object store; the memory adapter mirrors the same contract for tests.
- **Management UI:** The primary navigation includes Plugin Studio. Users can import a `.nova-plugin.json` manifest, validate it, review and explicitly approve requested permissions, install it, run available commands, disable it, or uninstall it.
- **Working command host:** The initial host supports `create-file`, `copy-text`, and `open-url`. Each command is re-authorized when run and requires a corresponding permission.
- **Example package:** `examples/plugins/nova-quickstart-kit.nova-plugin.json` demonstrates a multi-command plugin.

## Security boundaries

Phase 12 deliberately uses a declarative manifest format. NOVA BUILDER does **not** evaluate plugin JavaScript, load remote executable code, or expose arbitrary filesystem, shell, environment-variable, network-fetch, or gateway-secret access to imported plugins.

`create-file` is constrained to project-relative paths and blocks traversal, hidden environment files, `.git`, `node_modules`, and `.nova-data`. `open-url` accepts HTTPS URLs only and rejects embedded credentials. Clipboard writes and opening links are triggered by direct user interaction. Every command is checked against the installed plugin's enabled state and granted permission.

The permissions in this phase are capability gates inside NOVA's command host, not an operating-system sandbox. They do not make arbitrary third-party JavaScript safe; this phase intentionally does not execute such code.

## Manifest v1

A plugin declares `manifestVersion`, a stable package `id`, `name`, semantic `version`, `description`, `author`, optional HTTPS `homepage`, `permissions`, and one or more `commands`.

Supported actions:

| Action | Required permission | Behavior |
| --- | --- | --- |
| `create-file` | `workspace.files.write` | Creates a project-relative file in the currently open project. Existing files are not overwritten. |
| `copy-text` | `clipboard.write` | Copies a bounded text payload to the system clipboard. |
| `open-url` | `external.open` | Opens a validated HTTPS URL in a new tab. |

All permissions listed in a plugin manifest must be explicitly approved during installation. The plugin starts enabled after installation, and can be disabled at any time.

## Verification

The phase adds unit coverage for manifest normalization, unsupported actions, permission declarations, duplicate command IDs, path traversal, non-HTTPS URLs, lifecycle transitions, and persistent storage through the shared storage contract.

Before release, run:

- `npm run typecheck`
- `npm run lint`
- `npm test`
- `npm run build`

The browser UI should also be checked with an imported example manifest and an open test project. A remote marketplace, arbitrary JavaScript/MCP server runtime, OAuth flows, and plugin signing/distribution are not included in this foundation and require separate security designs.
