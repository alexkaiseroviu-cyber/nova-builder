import { PluginLifecycleError } from "./pluginRuntimeErrors";

export type PluginLifecycleState =
  | "unloaded"
  | "initializing"
  | "active"
  | "deactivating"
  | "faulted"
  | "terminated";

export interface PluginLifecycleRecord {
  pluginId: string;
  state: PluginLifecycleState;
  lastError?: string;
  activatedAt?: string;
  updatedAt: string;
}

const ALLOWED_TRANSITIONS: Record<PluginLifecycleState, readonly PluginLifecycleState[]> = {
  unloaded: ["initializing", "faulted", "terminated"],
  initializing: ["active", "faulted", "terminated", "unloaded"],
  active: ["deactivating", "faulted", "terminated"],
  deactivating: ["unloaded", "faulted", "terminated"],
  faulted: ["initializing", "unloaded", "terminated"],
  terminated: ["initializing", "unloaded"],
};

export type LifecycleListener = (record: PluginLifecycleRecord) => void;

export class PluginLifecycleManager {
  private readonly states = new Map<string, PluginLifecycleRecord>();
  private readonly listeners = new Set<LifecycleListener>();

  public getRecord(pluginId: string): PluginLifecycleRecord {
    const existing = this.states.get(pluginId);
    if (existing) return { ...existing };
    return {
      pluginId,
      state: "unloaded",
      updatedAt: new Date().toISOString(),
    };
  }

  public getState(pluginId: string): PluginLifecycleState {
    return this.states.get(pluginId)?.state ?? "unloaded";
  }

  public listRecords(): PluginLifecycleRecord[] {
    return Array.from(this.states.values()).map((r) => ({ ...r }));
  }

  public transition(
    pluginId: string,
    nextState: PluginLifecycleState,
    errorMessage?: string
  ): PluginLifecycleRecord {
    const current = this.getRecord(pluginId);
    if (current.state === nextState && !errorMessage) {
      return current;
    }
    const allowed = ALLOWED_TRANSITIONS[current.state];
    if (!allowed.includes(nextState)) {
      throw new PluginLifecycleError(
        pluginId,
        `Invalid lifecycle transition from "${current.state}" to "${nextState}".`
      );
    }

    const now = new Date().toISOString();
    const record: PluginLifecycleRecord = {
      pluginId,
      state: nextState,
      updatedAt: now,
      ...(nextState === "active"
        ? { activatedAt: now }
        : current.activatedAt
          ? { activatedAt: current.activatedAt }
          : {}),
      ...(errorMessage ? { lastError: errorMessage } : {}),
    };
    this.states.set(pluginId, record);
    for (const listener of this.listeners) {
      listener({ ...record });
    }
    return { ...record };
  }

  public remove(pluginId: string): void {
    this.states.delete(pluginId);
  }

  public subscribe(listener: LifecycleListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
