import type { InstalledPlugin } from "./contracts";
import { validatePluginManifest } from "./manifestValidator";

export class DuplicatePluginError extends Error {
  constructor(pluginId: string) {
    super(`Plugin "${pluginId}" is already registered.`);
    this.name = "DuplicatePluginError";
  }
}

function validateInstalledRecord(record: InstalledPlugin): InstalledPlugin {
  const manifest = validatePluginManifest(record.manifest);
  if (record.id !== manifest.id) {
    throw new Error("Installed plugin ID does not match its manifest ID.");
  }
  if (typeof record.enabled !== "boolean") {
    throw new Error(`Plugin "${record.id}" has an invalid enabled state.`);
  }
  if (!Array.isArray(record.grantedPermissions)) {
    throw new Error(`Plugin "${record.id}" has invalid granted permissions.`);
  }
  const granted = [...new Set(record.grantedPermissions)];
  if (
    granted.some((permission) => !manifest.permissions.includes(permission))
  ) {
    throw new Error(`Plugin "${record.id}" has a permission grant not declared by its manifest.`);
  }
  if (
    typeof record.installedAt !== "string" ||
    typeof record.updatedAt !== "string"
  ) {
    throw new Error(`Plugin "${record.id}" has invalid installation timestamps.`);
  }
  return {
    id: record.id,
    manifest,
    enabled: record.enabled,
    grantedPermissions: granted,
    installedAt: record.installedAt,
    updatedAt: record.updatedAt,
    ...(record.source ? { source: record.source } : {}),
    ...(record.packageDigest ? { packageDigest: record.packageDigest } : {}),
    ...(record.trustStatus ? { trustStatus: record.trustStatus } : {}),
    ...(record.runtimeEntryCode !== undefined
      ? { runtimeEntryCode: record.runtimeEntryCode }
      : {}),
  };
}

export class PluginRegistry {
  private readonly records = new Map<string, InstalledPlugin>();

  public list(): InstalledPlugin[] {
    return Array.from(this.records.values())
      .map((record) => structuredClone(record))
      .sort((a, b) => a.manifest.name.localeCompare(b.manifest.name));
  }

  public get(pluginId: string): InstalledPlugin | null {
    const record = this.records.get(pluginId);
    return record ? structuredClone(record) : null;
  }

  public replaceAll(records: readonly InstalledPlugin[]): void {
    const next = new Map<string, InstalledPlugin>();
    for (const record of records) {
      const checked = validateInstalledRecord(record);
      if (next.has(checked.id)) {
        throw new DuplicatePluginError(checked.id);
      }
      next.set(checked.id, structuredClone(checked));
    }
    this.records.clear();
    for (const [id, record] of next) this.records.set(id, record);
  }

  public register(record: InstalledPlugin): void {
    const checked = validateInstalledRecord(record);
    if (this.records.has(checked.id)) {
      throw new DuplicatePluginError(checked.id);
    }
    this.records.set(checked.id, structuredClone(checked));
  }

  public upsert(record: InstalledPlugin): void {
    const checked = validateInstalledRecord(record);
    this.records.set(checked.id, structuredClone(checked));
  }

  public remove(pluginId: string): boolean {
    return this.records.delete(pluginId);
  }
}
