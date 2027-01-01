import type { PluginEventName } from "../contracts";
import type { CapabilityEnforcer } from "../capabilities";
import { redactSensitiveValue } from "../redaction";
import { PluginCapabilityDeniedError } from "./pluginRuntimeErrors";

export interface PluginEventEnvelope {
  event: PluginEventName;
  timestamp: string;
  projectId?: string;
  payload: Record<string, unknown>;
}

export type PluginEventHandler = (envelope: PluginEventEnvelope) => void | Promise<void>;

interface Subscription {
  id: string;
  pluginId: string;
  event: PluginEventName;
  handler: PluginEventHandler;
}

export interface EventDispatchResult {
  delivered: number;
  denied: number;
  failed: number;
}

/**
 * Capability-gated event bus for plugins.
 * Enforces events.subscribe both at subscribe-time AND dispatch-time so revoking
 * permissions immediately stops future event delivery.
 */
export class PluginEventBus {
  private readonly subscriptions = new Map<string, Subscription>();
  private counter = 0;

  constructor(private readonly enforcer: CapabilityEnforcer) {}

  public subscribe(
    pluginId: string,
    event: PluginEventName,
    handler: PluginEventHandler
  ): () => void {
    const check = this.enforcer.check(pluginId, "events.subscribe", { event });
    if (!check.allowed) {
      throw new PluginCapabilityDeniedError(
        pluginId,
        "events.subscribe",
        check.reason ?? `Event subscription denied for "${event}".`
      );
    }

    const id = `sub-${++this.counter}`;
    this.subscriptions.set(id, { id, pluginId, event, handler });
    return () => {
      this.subscriptions.delete(id);
    };
  }

  public unsubscribeAll(pluginId: string): void {
    for (const [id, sub] of this.subscriptions.entries()) {
      if (sub.pluginId === pluginId) {
        this.subscriptions.delete(id);
      }
    }
  }

  public subscriptionCount(pluginId?: string): number {
    if (!pluginId) return this.subscriptions.size;
    let count = 0;
    for (const sub of this.subscriptions.values()) {
      if (sub.pluginId === pluginId) count++;
    }
    return count;
  }

  public async emit(
    event: PluginEventName,
    payload: Record<string, unknown>,
    projectId?: string
  ): Promise<EventDispatchResult> {
    const sanitizedPayload = redactSensitiveValue(payload) as Record<string, unknown>;
    const envelope: PluginEventEnvelope = {
      event,
      timestamp: new Date().toISOString(),
      ...(projectId ? { projectId } : {}),
      payload: sanitizedPayload,
    };

    let delivered = 0;
    let denied = 0;
    let failed = 0;

    for (const sub of Array.from(this.subscriptions.values())) {
      if (sub.event !== event) continue;
      // Re-verify live capability grant at delivery time
      const check = this.enforcer.check(sub.pluginId, "events.subscribe", { event });
      if (!check.allowed) {
        denied++;
        continue;
      }
      try {
        await sub.handler(structuredClone(envelope));
        delivered++;
      } catch {
        // Error isolation: a faulty plugin event handler never crashes host or other plugins
        failed++;
      }
    }

    return { delivered, denied, failed };
  }
}
