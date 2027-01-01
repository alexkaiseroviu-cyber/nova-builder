import type { GenerationRecord } from "../generation/models";
import type { Project } from "../projects/models";
import type { AppSettings } from "../settings/models";
import type { InstalledPlugin, PluginStorageEntry, PluginVersionBackup } from "../plugins/contracts";
import type { NovaStorageAdapter, StorageBackendInfo } from "./storageAdapter";
import { validateAndRepairProjectRecord, validateAndRepairSettingsRecord } from "./resilience";

const DEFAULT_DB_NAME = "nova-builder-db";
const DB_VERSION = 4;
const PROJECTS_STORE = "projects";
const SETTINGS_STORE = "settings";
const GENERATIONS_STORE = "generations";
const PLUGINS_STORE = "plugins";
const PLUGIN_STORAGE_STORE = "pluginStorage";
const PLUGIN_BACKUPS_STORE = "pluginBackups";
const SETTINGS_KEY = "app-settings";

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("IndexedDB request failed."));
  });
}

function transactionComplete(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(tx.error ?? new Error("IndexedDB transaction failed."));
    tx.onabort = () =>
      reject(tx.error ?? new Error("IndexedDB transaction aborted."));
  });
}

export class IndexedDBStorageAdapter implements NovaStorageAdapter {
  private readonly dbName: string;
  private dbPromise: Promise<IDBDatabase> | null = null;

  public readonly backendInfo: StorageBackendInfo;

  constructor(dbName: string = DEFAULT_DB_NAME) {
    this.dbName = dbName;
    this.backendInfo = {
      id: "indexeddb",
      label: "Browser IndexedDB",
      persistent: true,
      details: `Local-first IndexedDB database ("${dbName}", schema v${DB_VERSION}). Projects, settings, generation history, and installed plugins persist across reloads.`,
    };
  }

  private openDatabase(): Promise<IDBDatabase> {
    if (this.dbPromise) {
      return this.dbPromise;
    }

    if (typeof indexedDB === "undefined") {
      return Promise.reject(
        new Error("IndexedDB is not available in this environment.")
      );
    }

    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const openReq = indexedDB.open(this.dbName, DB_VERSION);

      openReq.onupgradeneeded = () => {
        const db = openReq.result;
        if (!db.objectStoreNames.contains(PROJECTS_STORE)) {
          const store = db.createObjectStore(PROJECTS_STORE, { keyPath: "id" });
          store.createIndex("updatedAt", "updatedAt", { unique: false });
        }
        if (!db.objectStoreNames.contains(SETTINGS_STORE)) {
          db.createObjectStore(SETTINGS_STORE);
        }
        if (!db.objectStoreNames.contains(GENERATIONS_STORE)) {
          const genStore = db.createObjectStore(GENERATIONS_STORE, {
            keyPath: "id",
          });
          genStore.createIndex("projectId", "projectId", { unique: false });
          genStore.createIndex("createdAt", "createdAt", { unique: false });
        }
        if (!db.objectStoreNames.contains(PLUGINS_STORE)) {
          db.createObjectStore(PLUGINS_STORE, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(PLUGIN_STORAGE_STORE)) {
          const psStore = db.createObjectStore(PLUGIN_STORAGE_STORE, { keyPath: "key" });
          psStore.createIndex("pluginId", "pluginId", { unique: false });
        }
        if (!db.objectStoreNames.contains(PLUGIN_BACKUPS_STORE)) {
          const pbStore = db.createObjectStore(PLUGIN_BACKUPS_STORE, { keyPath: "id" });
          pbStore.createIndex("pluginId", "pluginId", { unique: false });
        }
      };

      openReq.onsuccess = () => {
        const db = openReq.result;
        db.onversionchange = () => {
          db.close();
          this.dbPromise = null;
        };
        resolve(db);
      };

      openReq.onerror = () => {
        this.dbPromise = null;
        reject(openReq.error ?? new Error("Failed to open IndexedDB database."));
      };
    });

    return this.dbPromise;
  }

  public async listProjects(): Promise<Project[]> {
    const db = await this.openDatabase();
    const tx = db.transaction(PROJECTS_STORE, "readonly");
    const store = tx.objectStore(PROJECTS_STORE);
    const rawResults = await requestToPromise(store.getAll() as IDBRequest<unknown[]>);
    const recovered: Project[] = [];
    for (const raw of rawResults) {
      const checked = validateAndRepairProjectRecord(raw);
      if (checked) recovered.push(checked.value);
    }
    return recovered.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  public async getProject(id: string): Promise<Project | null> {
    const db = await this.openDatabase();
    const tx = db.transaction(PROJECTS_STORE, "readonly");
    const store = tx.objectStore(PROJECTS_STORE);
    const result = await requestToPromise(
      store.get(id) as IDBRequest<unknown>
    );
    if (!result) return null;
    const checked = validateAndRepairProjectRecord(result);
    return checked ? checked.value : null;
  }

  public async saveProject(project: Project): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction(PROJECTS_STORE, "readwrite");
    const store = tx.objectStore(PROJECTS_STORE);
    store.put(structuredClone(project));
    await transactionComplete(tx);
  }

  public async deleteProject(id: string): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction([PROJECTS_STORE, GENERATIONS_STORE], "readwrite");
    tx.objectStore(PROJECTS_STORE).delete(id);

    const genStore = tx.objectStore(GENERATIONS_STORE);
    const idx = genStore.index("projectId");
    const keys = await requestToPromise(
      idx.getAllKeys(IDBKeyRange.only(id)) as IDBRequest<IDBValidKey[]>
    );
    for (const key of keys) {
      genStore.delete(key);
    }

    await transactionComplete(tx);
  }

  public async loadSettings(): Promise<AppSettings | null> {
    const db = await this.openDatabase();
    const tx = db.transaction(SETTINGS_STORE, "readonly");
    const store = tx.objectStore(SETTINGS_STORE);
    const result = await requestToPromise(
      store.get(SETTINGS_KEY) as IDBRequest<unknown>
    );
    if (!result) return null;
    return validateAndRepairSettingsRecord(result).value;
  }

  public async saveSettings(settings: AppSettings): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction(SETTINGS_STORE, "readwrite");
    const store = tx.objectStore(SETTINGS_STORE);
    store.put(structuredClone(settings), SETTINGS_KEY);
    await transactionComplete(tx);
  }

  public async listGenerations(projectId: string): Promise<GenerationRecord[]> {
    const db = await this.openDatabase();
    const tx = db.transaction(GENERATIONS_STORE, "readonly");
    const idx = tx.objectStore(GENERATIONS_STORE).index("projectId");
    const results = await requestToPromise(
      idx.getAll(IDBKeyRange.only(projectId)) as IDBRequest<GenerationRecord[]>
    );
    return results.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  public async getGeneration(id: string): Promise<GenerationRecord | null> {
    const db = await this.openDatabase();
    const tx = db.transaction(GENERATIONS_STORE, "readonly");
    const result = await requestToPromise(
      tx.objectStore(GENERATIONS_STORE).get(id) as IDBRequest<
        GenerationRecord | undefined
      >
    );
    return result ?? null;
  }

  public async saveGeneration(record: GenerationRecord): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction(GENERATIONS_STORE, "readwrite");
    tx.objectStore(GENERATIONS_STORE).put(structuredClone(record));
    await transactionComplete(tx);
  }

  public async deleteGenerationsForProject(projectId: string): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction(GENERATIONS_STORE, "readwrite");
    const genStore = tx.objectStore(GENERATIONS_STORE);
    const idx = genStore.index("projectId");
    const keys = await requestToPromise(
      idx.getAllKeys(IDBKeyRange.only(projectId)) as IDBRequest<IDBValidKey[]>
    );
    for (const key of keys) {
      genStore.delete(key);
    }
    await transactionComplete(tx);
  }

  public async listPlugins(): Promise<InstalledPlugin[]> {
    const db = await this.openDatabase();
    const tx = db.transaction(PLUGINS_STORE, "readonly");
    const records = await requestToPromise(
      tx.objectStore(PLUGINS_STORE).getAll() as IDBRequest<InstalledPlugin[]>
    );
    return records.sort((a, b) =>
      a.manifest.name.localeCompare(b.manifest.name)
    );
  }

  public async getPlugin(id: string): Promise<InstalledPlugin | null> {
    const db = await this.openDatabase();
    const tx = db.transaction(PLUGINS_STORE, "readonly");
    const result = await requestToPromise(
      tx.objectStore(PLUGINS_STORE).get(id) as IDBRequest<
        InstalledPlugin | undefined
      >
    );
    return result ? structuredClone(result) : null;
  }

  public async savePlugin(plugin: InstalledPlugin): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction(PLUGINS_STORE, "readwrite");
    tx.objectStore(PLUGINS_STORE).put(structuredClone(plugin));
    await transactionComplete(tx);
  }

  public async deletePlugin(id: string): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction(PLUGINS_STORE, "readwrite");
    tx.objectStore(PLUGINS_STORE).delete(id);
    await transactionComplete(tx);
  }

  public async getPluginStorageValue(
    pluginId: string,
    storageKey: string
  ): Promise<string | null> {
    const db = await this.openDatabase();
    const tx = db.transaction(PLUGIN_STORAGE_STORE, "readonly");
    const compositeKey = `${pluginId}::${storageKey}`;
    const result = await requestToPromise(
      tx.objectStore(PLUGIN_STORAGE_STORE).get(compositeKey) as IDBRequest<
        PluginStorageEntry | undefined
      >
    );
    return result ? result.value : null;
  }

  public async setPluginStorageValue(
    pluginId: string,
    storageKey: string,
    value: string
  ): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction(PLUGIN_STORAGE_STORE, "readwrite");
    const entry: PluginStorageEntry = {
      key: `${pluginId}::${storageKey}`,
      pluginId,
      storageKey,
      value,
      updatedAt: new Date().toISOString(),
    };
    tx.objectStore(PLUGIN_STORAGE_STORE).put(entry);
    await transactionComplete(tx);
  }

  public async deletePluginStorageValue(
    pluginId: string,
    storageKey: string
  ): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction(PLUGIN_STORAGE_STORE, "readwrite");
    tx.objectStore(PLUGIN_STORAGE_STORE).delete(`${pluginId}::${storageKey}`);
    await transactionComplete(tx);
  }

  public async listPluginStorageKeys(pluginId: string): Promise<string[]> {
    const db = await this.openDatabase();
    const tx = db.transaction(PLUGIN_STORAGE_STORE, "readonly");
    const idx = tx.objectStore(PLUGIN_STORAGE_STORE).index("pluginId");
    const entries = await requestToPromise(
      idx.getAll(IDBKeyRange.only(pluginId)) as IDBRequest<PluginStorageEntry[]>
    );
    return entries.map((e) => e.storageKey).sort();
  }

  public async clearPluginStorage(pluginId: string): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction(PLUGIN_STORAGE_STORE, "readwrite");
    const store = tx.objectStore(PLUGIN_STORAGE_STORE);
    const idx = store.index("pluginId");
    const keys = await requestToPromise(
      idx.getAllKeys(IDBKeyRange.only(pluginId)) as IDBRequest<IDBValidKey[]>
    );
    for (const key of keys) {
      store.delete(key);
    }
    await transactionComplete(tx);
  }

  public async savePluginBackup(backup: PluginVersionBackup): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction(PLUGIN_BACKUPS_STORE, "readwrite");
    tx.objectStore(PLUGIN_BACKUPS_STORE).put(structuredClone(backup));
    await transactionComplete(tx);
  }

  public async listPluginBackups(pluginId: string): Promise<PluginVersionBackup[]> {
    const db = await this.openDatabase();
    const tx = db.transaction(PLUGIN_BACKUPS_STORE, "readonly");
    const idx = tx.objectStore(PLUGIN_BACKUPS_STORE).index("pluginId");
    const records = await requestToPromise(
      idx.getAll(IDBKeyRange.only(pluginId)) as IDBRequest<PluginVersionBackup[]>
    );
    return records
      .map((r) => structuredClone(r))
      .sort((a, b) => b.backedUpAt.localeCompare(a.backedUpAt));
  }

  public async deletePluginBackups(pluginId: string): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction(PLUGIN_BACKUPS_STORE, "readwrite");
    const store = tx.objectStore(PLUGIN_BACKUPS_STORE);
    const idx = store.index("pluginId");
    const keys = await requestToPromise(
      idx.getAllKeys(IDBKeyRange.only(pluginId)) as IDBRequest<IDBValidKey[]>
    );
    for (const key of keys) {
      store.delete(key);
    }
    await transactionComplete(tx);
  }

  public async close(): Promise<void> {
    if (!this.dbPromise) return;
    const db = await this.dbPromise;
    db.close();
    this.dbPromise = null;
  }
}
