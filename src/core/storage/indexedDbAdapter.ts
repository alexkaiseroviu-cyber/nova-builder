import type { Project } from "../projects/models";
import type { AppSettings } from "../settings/models";
import type { NovaStorageAdapter, StorageBackendInfo } from "./storageAdapter";

const DEFAULT_DB_NAME = "nova-builder-db";
const DB_VERSION = 1;
const PROJECTS_STORE = "projects";
const SETTINGS_STORE = "settings";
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
      details: `Local-first IndexedDB database ("${dbName}", schema v${DB_VERSION}). Data persists across browser reloads.`,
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
    const results = await requestToPromise(store.getAll() as IDBRequest<Project[]>);
    return results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  public async getProject(id: string): Promise<Project | null> {
    const db = await this.openDatabase();
    const tx = db.transaction(PROJECTS_STORE, "readonly");
    const store = tx.objectStore(PROJECTS_STORE);
    const result = await requestToPromise(
      store.get(id) as IDBRequest<Project | undefined>
    );
    return result ?? null;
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
    const tx = db.transaction(PROJECTS_STORE, "readwrite");
    const store = tx.objectStore(PROJECTS_STORE);
    store.delete(id);
    await transactionComplete(tx);
  }

  public async loadSettings(): Promise<AppSettings | null> {
    const db = await this.openDatabase();
    const tx = db.transaction(SETTINGS_STORE, "readonly");
    const store = tx.objectStore(SETTINGS_STORE);
    const result = await requestToPromise(
      store.get(SETTINGS_KEY) as IDBRequest<AppSettings | undefined>
    );
    return result ?? null;
  }

  public async saveSettings(settings: AppSettings): Promise<void> {
    const db = await this.openDatabase();
    const tx = db.transaction(SETTINGS_STORE, "readwrite");
    const store = tx.objectStore(SETTINGS_STORE);
    store.put(structuredClone(settings), SETTINGS_KEY);
    await transactionComplete(tx);
  }

  public async close(): Promise<void> {
    if (!this.dbPromise) return;
    const db = await this.dbPromise;
    db.close();
    this.dbPromise = null;
  }
}
