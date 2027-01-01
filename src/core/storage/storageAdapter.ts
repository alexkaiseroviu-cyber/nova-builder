import type { GenerationRecord } from "../generation/models";
import type { Project } from "../projects/models";
import type { AppSettings } from "../settings/models";
import type {
  InstalledPlugin,
  PluginVersionBackup,
} from "../plugins/contracts";

export interface StorageBackendInfo {
  id: "indexeddb" | "memory";
  label: string;
  persistent: boolean;
  details: string;
}

export interface ProjectStorageAdapter {
  readonly backendInfo: StorageBackendInfo;
  listProjects(): Promise<Project[]>;
  getProject(id: string): Promise<Project | null>;
  saveProject(project: Project): Promise<void>;
  deleteProject(id: string): Promise<void>;
}

export interface SettingsStorageAdapter {
  readonly backendInfo: StorageBackendInfo;
  loadSettings(): Promise<AppSettings | null>;
  saveSettings(settings: AppSettings): Promise<void>;
}

export interface GenerationStorageAdapter {
  readonly backendInfo: StorageBackendInfo;
  listGenerations(projectId: string): Promise<GenerationRecord[]>;
  getGeneration(id: string): Promise<GenerationRecord | null>;
  saveGeneration(record: GenerationRecord): Promise<void>;
  deleteGenerationsForProject(projectId: string): Promise<void>;
}

export interface PluginStorageAdapter {
  readonly backendInfo: StorageBackendInfo;
  listPlugins(): Promise<InstalledPlugin[]>;
  getPlugin(id: string): Promise<InstalledPlugin | null>;
  savePlugin(plugin: InstalledPlugin): Promise<void>;
  deletePlugin(id: string): Promise<void>;
  /** Plugin-scoped key-value storage isolated strictly by pluginId */
  getPluginStorageValue(pluginId: string, key: string): Promise<string | null>;
  setPluginStorageValue(pluginId: string, key: string, value: string): Promise<void>;
  deletePluginStorageValue(pluginId: string, key: string): Promise<void>;
  listPluginStorageKeys(pluginId: string): Promise<string[]>;
  clearPluginStorage(pluginId: string): Promise<void>;
  /** Version backups for plugin upgrade/rollback */
  savePluginBackup(backup: PluginVersionBackup): Promise<void>;
  listPluginBackups(pluginId: string): Promise<PluginVersionBackup[]>;
  deletePluginBackups(pluginId: string): Promise<void>;
}

export type NovaStorageAdapter = ProjectStorageAdapter &
  SettingsStorageAdapter &
  GenerationStorageAdapter &
  PluginStorageAdapter;
