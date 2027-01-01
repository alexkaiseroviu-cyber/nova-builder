import type {
  InstalledPlugin,
  PluginManifest,
  PluginPermission,
  PluginTrustStatus,
  PluginVersionBackup,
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

export interface InstallPluginOptions {
  source?: InstalledPlugin["source"];
  packageDigest?: string;
  trustStatus?: PluginTrustStatus;
  runtimeEntryCode?: string;
}

export type PluginChangeEvent =
  | { type: "installed"; plugin: InstalledPlugin }
  | { type: "updated"; plugin: InstalledPlugin }
  | { type: "permissions-changed"; plugin: InstalledPlugin }
  | { type: "uninstalled"; pluginId: string };

export class PluginService {
  public readonly registry = new PluginRegistry();
  private readonly changeListeners = new Set<(event: PluginChangeEvent) => void>();

  constructor(private readonly storage: NovaStorageAdapter) {}

  public onPluginChanged(
    listener: (event: PluginChangeEvent) => void
  ): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  private emitChange(event: PluginChangeEvent): void {
    for (const listener of this.changeListeners) {
      listener(event);
    }
  }

  public async listInstalled(): Promise<InstalledPlugin[]> {
    const saved = await this.storage.listPlugins();
    this.registry.replaceAll(saved);
    return this.registry.list();
  }

  public async getInstalled(pluginId: string): Promise<InstalledPlugin | null> {
    const record = await this.storage.getPlugin(pluginId);
    if (!record) return null;
    this.registry.upsert(record);
    return structuredClone(record);
  }

  public async install(
    rawManifest: unknown,
    grantedPermissions: readonly PluginPermission[],
    options: InstallPluginOptions = {}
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
      source: options.source ?? "manifest",
      ...(options.packageDigest ? { packageDigest: options.packageDigest } : {}),
      trustStatus: options.trustStatus ?? "unsigned",
      ...(options.runtimeEntryCode !== undefined
        ? { runtimeEntryCode: options.runtimeEntryCode }
        : {}),
    };

    await this.storage.savePlugin(installed);
    this.registry.register(installed);
    this.emitChange({ type: "installed", plugin: structuredClone(installed) });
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
    this.emitChange({ type: "updated", plugin: structuredClone(updated) });
    return structuredClone(updated);
  }

  /**
   * Live permission update: revoking or granting permissions immediately notifies
   * the runtime so active capability grants are invalidated/refreshed.
   */
  public async updatePermissions(
    pluginId: string,
    grantedPermissions: readonly PluginPermission[]
  ): Promise<InstalledPlugin> {
    const current = await this.storage.getPlugin(pluginId);
    if (!current) throw new PluginNotFoundError(pluginId);

    const uniqueGrants = [...new Set(grantedPermissions)];
    for (const permission of uniqueGrants) {
      if (!current.manifest.permissions.includes(permission)) {
        throw new PluginPermissionError(
          `Permission "${permission}" is not declared by plugin "${pluginId}".`
        );
      }
    }

    const updated: InstalledPlugin = {
      ...current,
      grantedPermissions: uniqueGrants,
      updatedAt: new Date().toISOString(),
    };
    await this.storage.savePlugin(updated);
    this.registry.upsert(updated);
    this.emitChange({
      type: "permissions-changed",
      plugin: structuredClone(updated),
    });
    return structuredClone(updated);
  }

  /**
   * Upgrades an installed plugin to a new validated manifest/package, storing a
   * full backup snapshot of the previous version to support rollback.
   */
  public async upgrade(
    rawManifest: unknown,
    grantedPermissions: readonly PluginPermission[],
    options: InstallPluginOptions = {}
  ): Promise<InstalledPlugin> {
    const manifest = validatePluginManifest(rawManifest);
    const current = await this.storage.getPlugin(manifest.id);
    if (!current) throw new PluginNotFoundError(manifest.id);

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
        `Grant every required permission before upgrading: ${missing.join(", ")}.`
      );
    }

    const backup: PluginVersionBackup = {
      id: `${current.id}@${current.manifest.version}@${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      pluginId: current.id,
      version: current.manifest.version,
      snapshot: structuredClone(current),
      backedUpAt: new Date().toISOString(),
    };
    await this.storage.savePluginBackup(backup);

    const upgraded: InstalledPlugin = {
      ...current,
      manifest,
      grantedPermissions: uniqueGrants,
      updatedAt: new Date().toISOString(),
      source: options.source ?? current.source ?? "package",
      ...(options.packageDigest
        ? { packageDigest: options.packageDigest }
        : {}),
      trustStatus: options.trustStatus ?? "unsigned",
      ...(options.runtimeEntryCode !== undefined
        ? { runtimeEntryCode: options.runtimeEntryCode }
        : {}),
    };

    await this.storage.savePlugin(upgraded);
    this.registry.upsert(upgraded);
    this.emitChange({ type: "updated", plugin: structuredClone(upgraded) });
    return structuredClone(upgraded);
  }

  public async listBackups(pluginId: string): Promise<PluginVersionBackup[]> {
    return this.storage.listPluginBackups(pluginId);
  }

  /**
   * Rolls back an installed plugin to its most recent backup (or a specific backupId).
   */
  public async rollback(
    pluginId: string,
    backupId?: string
  ): Promise<InstalledPlugin> {
    const current = await this.storage.getPlugin(pluginId);
    if (!current) throw new PluginNotFoundError(pluginId);

    const backups = await this.storage.listPluginBackups(pluginId);
    const target = backupId
      ? backups.find((b) => b.id === backupId)
      : backups[0];
    if (!target) {
      throw new Error(`No rollback backup available for plugin "${pluginId}".`);
    }

    const restored: InstalledPlugin = {
      ...structuredClone(target.snapshot),
      updatedAt: new Date().toISOString(),
    };
    await this.storage.savePlugin(restored);
    this.registry.upsert(restored);
    this.emitChange({ type: "updated", plugin: structuredClone(restored) });
    return structuredClone(restored);
  }

  public async uninstall(pluginId: string): Promise<void> {
    const current = await this.storage.getPlugin(pluginId);
    if (!current) throw new PluginNotFoundError(pluginId);
    await this.storage.deletePlugin(pluginId);
    await this.storage.clearPluginStorage(pluginId);
    await this.storage.deletePluginBackups(pluginId);
    this.registry.remove(pluginId);
    this.emitChange({ type: "uninstalled", pluginId });
  }
}
