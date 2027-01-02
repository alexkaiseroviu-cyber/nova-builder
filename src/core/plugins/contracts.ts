export const NOVA_PLUGIN_MANIFEST_VERSION = 1 as const;
export const NOVA_PLUGIN_MANIFEST_V2 = 2 as const;
export const NOVA_PLUGIN_SDK_VERSION = "1.0.0" as const;

export type NovaPluginManifestVersion =
  | typeof NOVA_PLUGIN_MANIFEST_VERSION
  | typeof NOVA_PLUGIN_MANIFEST_V2;

/**
 * Legacy Phase 12 permissions (retained for full Manifest v1 backward compatibility).
 */
export const PLUGIN_PERMISSIONS = [
  "workspace.files.write",
  "clipboard.write",
  "external.open",
] as const;

/**
 * Phase 13 granular capability identifiers spanning Workspace, Editor, AI,
 * Storage, Network, UI, and Events, plus Phase 12 legacy capabilities.
 */
export const PLUGIN_CAPABILITIES = [
  // Phase 12 legacy permissions (kept first-class)
  "workspace.files.write",
  "clipboard.write",
  "external.open",
  // Phase 13 granular capabilities
  "workspace.metadata.read",
  "workspace.files.create",
  "workspace.files.modify",
  "editor.panels.register",
  "editor.commands.register",
  "ai.generation.request",
  "ai.models.read",
  "storage.plugin.rw",
  "network.https.fetch",
  "ui.toolbar.register",
  "ui.contextMenu.register",
  "events.subscribe",
  // VM capabilities - read-only inspection
  "vm.machines.read",
  "vm.machine.read",
  "vm.registers.read",
  "vm.memory.read",
  "vm.disk.read",
  "vm.snapshots.read",
  // VM capabilities - lifecycle operations (require approval)
  "vm.machine.create",
  "vm.machine.delete",
  "vm.machine.power",
  "vm.machine.reset",
  "vm.machine.pause",
  "vm.snapshots.create",
  "vm.snapshots.delete",
  "vm.snapshots.restore",
] as const;

export type PluginPermission = (typeof PLUGIN_CAPABILITIES)[number];
export type LegacyPluginPermission = (typeof PLUGIN_PERMISSIONS)[number];

export type CapabilityCategory =
  | "Workspace"
  | "Editor"
  | "AI"
  | "Storage"
  | "Network"
  | "UI"
  | "Events"
  | "System"
  | "VM";

export type CapabilityRisk = "low" | "medium" | "high";

export const PLUGIN_PERMISSION_LABELS: Record<PluginPermission, string> = {
  "workspace.files.write": "Create files in the active project",
  "clipboard.write": "Write text to the system clipboard",
  "external.open": "Open HTTPS links in a new browser tab",
  "workspace.metadata.read": "Read active project metadata and file list",
  "workspace.files.create": "Create new files in the active project",
  "workspace.files.modify": "Modify approved files in the active project",
  "editor.panels.register": "Register custom editor panels and inspectors",
  "editor.commands.register": "Register executable editor commands",
  "ai.generation.request": "Request AI generation via approved host APIs",
  "ai.models.read": "Read permitted AI model metadata",
  "storage.plugin.rw": "Store persistent plugin-owned key-value data",
  "network.https.fetch": "Fetch explicitly allowlisted HTTPS endpoints",
  "ui.toolbar.register": "Register workspace toolbar actions",
  "ui.contextMenu.register": "Register contextual menu actions",
  "events.subscribe": "Subscribe to approved application events",
  "vm.machines.read": "List virtual machines and their status",
  "vm.machine.read": "Inspect a virtual machine's details",
  "vm.registers.read": "Read CPU register values",
  "vm.memory.read": "Read virtual machine memory",
  "vm.disk.read": "List virtual disk files",
  "vm.snapshots.read": "List machine snapshots",
  "vm.machine.create": "Create a new virtual machine",
  "vm.machine.delete": "Delete a virtual machine",
  "vm.machine.power": "Power on or off a virtual machine",
  "vm.machine.reset": "Reset a virtual machine",
  "vm.machine.pause": "Pause or resume a virtual machine",
  "vm.snapshots.create": "Create a machine snapshot",
  "vm.snapshots.delete": "Delete a machine snapshot",
  "vm.snapshots.restore": "Restore a machine snapshot",
};

export const APPROVED_PLUGIN_EVENTS = [
  "project.opened",
  "project.saved",
  "file.created",
  "file.updated",
  "file.deleted",
  "command.executed",
  "plugin.activated",
  "plugin.deactivated",
  "vm.machine.created",
  "vm.machine.deleted",
  "vm.machine.stateChanged",
  "vm.snapshot.created",
  "vm.snapshot.restored",
] as const;

export type PluginEventName = (typeof APPROVED_PLUGIN_EVENTS)[number];

export type PluginUIExtensionPoint =
  | "editor-panel"
  | "workspace-tool"
  | "toolbar-command"
  | "context-menu-action"
  | "project-inspector"
  | "property-panel"
  | "developer-utility";

export type PluginCategory =
  | "productivity"
  | "editor"
  | "ai"
  | "ui"
  | "testing"
  | "deployment"
  | "developer-tools"
  | "other";

export type PluginCommandAction =
  | { type: "create-file"; path: string; content: string }
  | { type: "copy-text"; text: string }
  | { type: "open-url"; url: string }
  | { type: "runtime-handler"; handler: string };

export interface PluginCommand {
  id: string;
  name: string;
  description: string;
  action: PluginCommandAction;
}

export interface PluginUIExtensionDeclaration {
  id: string;
  point: PluginUIExtensionPoint;
  title: string;
  description?: string;
  commandId?: string;
  icon?: string;
}

export interface PluginPublisherInfo {
  name: string;
  id?: string;
  website?: string;
  verified?: boolean;
}

export interface PluginManifest {
  manifestVersion: NovaPluginManifestVersion;
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  homepage?: string;
  permissions: PluginPermission[];
  commands: PluginCommand[];
  /** Phase 13 optional fields (supported on v2, optional on v1) */
  sdkVersion?: string;
  entry?: string;
  networkAllowlist?: string[];
  events?: PluginEventName[];
  uiExtensions?: PluginUIExtensionDeclaration[];
  category?: PluginCategory;
  publisher?: PluginPublisherInfo;
}

export type PluginTrustStatus =
  | "unsigned"
  | "unverified-signature"
  | "verified";

export interface InstalledPlugin {
  id: string;
  manifest: PluginManifest;
  enabled: boolean;
  grantedPermissions: PluginPermission[];
  installedAt: string;
  updatedAt: string;
  /** Phase 13 optional metadata */
  source?: "manifest" | "package" | "local-catalog" | "remote-catalog" | "developer-studio";
  packageDigest?: string;
  trustStatus?: PluginTrustStatus;
  runtimeEntryCode?: string;
}

export interface PluginVersionBackup {
  id: string;
  pluginId: string;
  version: string;
  snapshot: InstalledPlugin;
  backedUpAt: string;
}

export interface PluginStorageEntry {
  key: string;
  pluginId: string;
  storageKey: string;
  value: string;
  updatedAt: string;
}

export function permissionForPluginAction(
  action: PluginCommandAction
): PluginPermission {
  switch (action.type) {
    case "create-file":
      return "workspace.files.write";
    case "copy-text":
      return "clipboard.write";
    case "open-url":
      return "external.open";
    case "runtime-handler":
      return "editor.commands.register";
  }
}

export function pluginHasPermission(
  plugin: InstalledPlugin,
  permission: PluginPermission
): boolean {
  if (!plugin.enabled) {
    return false;
  }
  const hasDirect =
    plugin.grantedPermissions.includes(permission) &&
    plugin.manifest.permissions.includes(permission);
  if (hasDirect) {
    return true;
  }
  // Backward compatibility: workspace.files.write implies workspace.files.create and vice versa
  if (permission === "workspace.files.create") {
    return (
      plugin.grantedPermissions.includes("workspace.files.write") &&
      plugin.manifest.permissions.includes("workspace.files.write")
    );
  }
  if (permission === "workspace.files.write") {
    return (
      plugin.grantedPermissions.includes("workspace.files.create") &&
      plugin.manifest.permissions.includes("workspace.files.create")
    );
  }
  return false;
}

export function canRunPluginCommand(
  plugin: InstalledPlugin,
  command: PluginCommand
): boolean {
  return pluginHasPermission(plugin, permissionForPluginAction(command.action));
}
