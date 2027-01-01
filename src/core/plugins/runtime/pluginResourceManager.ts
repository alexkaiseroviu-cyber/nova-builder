import { PluginResourceLimitError } from "./pluginRuntimeErrors";

export interface PluginResourceLimits {
  /** Max wall-clock/CPU time per command execution (ms) */
  executionTimeoutMs: number;
  /** Max concurrent executions per plugin */
  maxConcurrentExecutions: number;
  /** Max total storage bytes per plugin across all keys */
  maxStorageBytesPerPlugin: number;
  /** Max single storage value size (bytes) */
  maxStorageEntryBytes: number;
  /** Max storage keys per plugin */
  maxStorageKeysPerPlugin: number;
  /** Max log entries retained per plugin */
  maxLogEntriesPerPlugin: number;
  /** Max network response size (bytes) */
  maxNetworkResponseBytes: number;
}

export const DEFAULT_PLUGIN_RESOURCE_LIMITS: PluginResourceLimits = {
  executionTimeoutMs: 5_000,
  maxConcurrentExecutions: 3,
  maxStorageBytesPerPlugin: 512 * 1024,
  maxStorageEntryBytes: 64 * 1024,
  maxStorageKeysPerPlugin: 100,
  maxLogEntriesPerPlugin: 200,
  maxNetworkResponseBytes: 256 * 1024,
};

interface ActiveExecution {
  executionId: string;
  pluginId: string;
  controller: AbortController;
  startedAt: number;
}

export class PluginResourceManager {
  public readonly limits: PluginResourceLimits;
  private readonly activeExecutions = new Map<string, ActiveExecution>();
  private executionCounter = 0;

  constructor(limits: Partial<PluginResourceLimits> = {}) {
    this.limits = { ...DEFAULT_PLUGIN_RESOURCE_LIMITS, ...limits };
  }

  public beginExecution(pluginId: string): {
    executionId: string;
    controller: AbortController;
  } {
    const activeCount = this.getActiveExecutionCount(pluginId);
    if (activeCount >= this.limits.maxConcurrentExecutions) {
      throw new PluginResourceLimitError(
        pluginId,
        `Plugin "${pluginId}" reached the maximum of ${this.limits.maxConcurrentExecutions} concurrent executions.`
      );
    }

    const executionId = `exec-${++this.executionCounter}`;
    const controller = new AbortController();
    this.activeExecutions.set(executionId, {
      executionId,
      pluginId,
      controller,
      startedAt: Date.now(),
    });
    return { executionId, controller };
  }

  public endExecution(executionId: string): void {
    this.activeExecutions.delete(executionId);
  }

  public cancelExecution(executionId: string, reason = "Cancelled by host"): boolean {
    const active = this.activeExecutions.get(executionId);
    if (!active) return false;
    active.controller.abort(reason);
    this.activeExecutions.delete(executionId);
    return true;
  }

  public cancelAllForPlugin(pluginId: string, reason = "Plugin terminated"): number {
    let cancelled = 0;
    for (const [id, active] of this.activeExecutions.entries()) {
      if (active.pluginId === pluginId) {
        active.controller.abort(reason);
        this.activeExecutions.delete(id);
        cancelled++;
      }
    }
    return cancelled;
  }

  public cancelAll(reason = "Runtime shutdown"): number {
    let cancelled = 0;
    for (const [id, active] of this.activeExecutions.entries()) {
      active.controller.abort(reason);
      this.activeExecutions.delete(id);
      cancelled++;
    }
    return cancelled;
  }

  public getActiveExecutionCount(pluginId?: string): number {
    if (!pluginId) return this.activeExecutions.size;
    let count = 0;
    for (const active of this.activeExecutions.values()) {
      if (active.pluginId === pluginId) count++;
    }
    return count;
  }
}
