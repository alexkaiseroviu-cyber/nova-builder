export const NOVA_PLUGIN_MANIFEST_VERSION = 1 as const;

export const PLUGIN_PERMISSIONS = [
  "workspace.files.write",
  "clipboard.write",
  "external.open",
] as const;

export type PluginPermission = (typeof PLUGIN_PERMISSIONS)[number];

export const PLUGIN_PERMISSION_LABELS: Record<PluginPermission, string> = {
  "workspace.files.write": "Create files in the active project",
  "clipboard.write": "Write text to the system clipboard",
  "external.open": "Open HTTPS links in a new browser tab",
};

export type PluginCommandAction =
  | { type: "create-file"; path: string; content: string }
  | { type: "copy-text"; text: string }
  | { type: "open-url"; url: string };

export interface PluginCommand {
  id: string;
  name: string;
  description: string;
  action: PluginCommandAction;
}

export interface PluginManifest {
  manifestVersion: typeof NOVA_PLUGIN_MANIFEST_VERSION;
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  homepage?: string;
  permissions: PluginPermission[];
  commands: PluginCommand[];
}

export interface InstalledPlugin {
  id: string;
  manifest: PluginManifest;
  enabled: boolean;
  grantedPermissions: PluginPermission[];
  installedAt: string;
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
  }
}

export function pluginHasPermission(
  plugin: InstalledPlugin,
  permission: PluginPermission
): boolean {
  return (
    plugin.enabled &&
    plugin.grantedPermissions.includes(permission) &&
    plugin.manifest.permissions.includes(permission)
  );
}

export function canRunPluginCommand(
  plugin: InstalledPlugin,
  command: PluginCommand
): boolean {
  return pluginHasPermission(plugin, permissionForPluginAction(command.action));
}
