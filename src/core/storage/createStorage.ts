import { IndexedDBStorageAdapter } from "./indexedDbAdapter";
import { MemoryStorageAdapter } from "./memoryAdapter";
import type { NovaStorageAdapter } from "./storageAdapter";

export function createDefaultStorage(dbName?: string): NovaStorageAdapter {
  if (typeof indexedDB !== "undefined") {
    return new IndexedDBStorageAdapter(dbName);
  }
  return new MemoryStorageAdapter();
}
