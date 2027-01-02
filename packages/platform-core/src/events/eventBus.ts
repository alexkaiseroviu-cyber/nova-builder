// Platform Event Bus - Typed publish/subscribe for cross-module communication

export type PlatformEventMap = {
  // Project events
  "project.created": { projectId: string; name: string };
  "project.updated": { projectId: string; changes: Record<string, unknown> };
  "project.opened": { projectId: string };
  "project.closed": { projectId: string };

  // VM events
  "vm.machine.created": { machineId: string; name: string };
  "vm.machine.deleted": { machineId: string };
  "vm.machine.stateChanged": { machineId: string; status: string; previousStatus: string };
  "vm.machine.started": { machineId: string };
  "vm.machine.paused": { machineId: string };
  "vm.machine.halted": { machineId: string; reason: string };
  "vm.machine.reset": { machineId: string };
  "vm.snapshot.created": { snapshotId: string; machineId: string; name: string };
  "vm.snapshot.restored": { snapshotId: string; machineId: string };

  // Plugin events
  "plugin.installed": { pluginId: string; name: string; version: string };
  "plugin.activated": { pluginId: string };
  "plugin.deactivated": { pluginId: string };

  // Connector events
  "connector.connected": { connectorId: string; name: string };
  "connector.disconnected": { connectorId: string };

  // Workflow events
  "workflow.completed": { workflowId: string; result: unknown };
  "workflow.failed": { workflowId: string; error: string };

  // System events
  "system.error": { source: string; error: string; stack?: string };
  "system.warning": { source: string; message: string };
  "system.info": { source: string; message: string };
};

export type PlatformEventName = keyof PlatformEventMap;

export interface PlatformEvent<T extends PlatformEventName = PlatformEventName> {
  type: T;
  payload: PlatformEventMap[T];
  timestamp: number;
  source?: string;
}

type EventHandler<T extends PlatformEventName> = (
  event: PlatformEvent<T>
) => void | Promise<void>;

export class PlatformEventBus {
  private handlers = new Map<PlatformEventName, Set<EventHandler<PlatformEventName>>>();
  private history: PlatformEvent[] = [];
  private maxHistory = 100;

  subscribe<T extends PlatformEventName>(
    event: T,
    handler: EventHandler<T>
  ): () => void {
    if (!this.handlers.has(event)) {
      this.handlers.set(event, new Set());
    }
    this.handlers.get(event)!.add(handler as EventHandler<PlatformEventName>);

    // Return unsubscribe function
    return () => {
      this.handlers.get(event)?.delete(handler as EventHandler<PlatformEventName>);
    };
  }

  async publish<T extends PlatformEventName>(
    type: T,
    payload: PlatformEventMap[T],
    source?: string
  ): Promise<void> {
    const event: PlatformEvent<T> = {
      type,
      payload,
      timestamp: Date.now(),
      ...(source ? { source } : {}),
    };

    // Add to history
    this.history.push(event as PlatformEvent);
    if (this.history.length > this.maxHistory) {
      this.history.shift();
    }

    // Notify handlers
    const handlers = this.handlers.get(type);
    if (handlers) {
      await Promise.allSettled(
        Array.from(handlers).map((handler) => handler(event as PlatformEvent<T>))
      );
    }
  }

  getHistory(type?: PlatformEventName): PlatformEvent[] {
    if (type) {
      return this.history.filter((e) => e.type === type);
    }
    return [...this.history];
  }

  clearHistory(): void {
    this.history = [];
  }

  removeAllHandlers(event?: PlatformEventName): void {
    if (event) {
      this.handlers.delete(event);
    } else {
      this.handlers.clear();
    }
  }
}

// Singleton instance
export const platformEvents = new PlatformEventBus();
