import type {
  InstalledPlugin,
  PluginManifest,
  PluginPermission,
} from "./contracts";
import { validatePluginManifest } from "./manifestValidator";
import { PluginRegistry } from "./pluginRegistry";
import type { NovaStorageAdapter } from "../storage/storageAdapter";

export class PluginAlreadyInstalledError extends Error {
  constructor(pluginId: string) {
    super(`Plugin "${pluginId}" is already installed.`);
    this.name = "PluginAlreadyInstalledError";
  }
}

export class PluginNotFoundError extends Error {
  constructor(pluginId: string) {
    super(`Plugin "${pluginId}" is not installed.`);
    this.name = "PluginNotFoundError";
  }
}

export class PluginPermissionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PluginPermissionError";
  }
}

export class PluginService {
  public readonly registry = new PluginRegistry();

  constructor(private readonly storage: NovaStorageAdapter) {}

  public async listInstalled(): Promise<InstalledPlugin[]> {
    const saved = await this.storage.listPlugins();
    this.registry.replaceAll(saved);
    return this.registry.list();
  }

  public async install(
    rawManifest: unknown,
    grantedPermissions: readonly PluginPermission[]
  ): Promise<InstalledPlugin> {
    const manifest: PluginManifest = validatePluginManifest(rawManifest);
    if (await this.storage.getPlugin(manifest.id)) {
      throw new PluginAlreadyInstalledError(manifest.id);
    }

    const uniqueGrants = [...new Set(grantedPermissions)];
    for (const permission of uniqueGrants) {
      if (!manifest.permissions.includes(permission)) {
        throw new PluginPermissionError(
          `Permission "${permission}" is not declared by plugin "${manifest.id}".`
        );
      }
    }

    const missing = manifest.permissions.filter(
      (permission) => !uniqueGrants.includes(permission)
    );
    if (missing.length > 0) {
      throw new PluginPermissionError(
        `Grant every required permission before installing: ${missing.join(", ")}.`
      );
    }

    const now = new Date().toISOString();
    const installed: InstalledPlugin = {
      id: manifest.id,
      manifest,
      enabled: true,
      grantedPermissions: uniqueGrants,
      installedAt: now,
      updatedAt: now,
    };

    await this.storage.savePlugin(installed);
    this.registry.register(installed);
    return structuredClone(installed);
  }

  public async setEnabled(
    pluginId: string,
    enabled: boolean
  ): Promise<InstalledPlugin> {
    const current = await this.storage.getPlugin(pluginId);
    if (!current) throw new PluginNotFoundError(pluginId);

    if (enabled) {
      const missing = current.manifest.permissions.filter(
        (permission) => !current.grantedPermissions.includes(permission)
      );
      if (missing.length > 0) {
        throw new PluginPermissionError(
          `Plugin cannot be enabled until permissions are granted: ${missing.join(", ")}.`
        );
      }
    }

    const updated: InstalledPlugin = {
      ...current,
      enabled,
      updatedAt: new Date().toISOString(),
    };
    await this.storage.savePlugin(updated);
    this.registry.upsert(updated);
    return structuredClone(updated);
  }

  public async uninstall(pluginId: string): Promise<void> {
    const current = await this.storage.getPlugin(pluginId);
    if (!current) throw new PluginNotFoundError(pluginId);
    await this.storage.deletePlugin(pluginId);
    this.registry.remove(pluginId);
  }
}
