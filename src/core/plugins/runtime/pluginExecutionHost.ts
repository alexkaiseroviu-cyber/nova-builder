import type { InstalledPlugin } from "../contracts";
import { redactSensitiveText } from "../redaction";
import { PluginHostContext, type PluginHostServices } from "./pluginContext";
import {
  createPluginSandbox,
  type PluginSandboxInstance,
} from "./pluginSandbox";
import { PluginSandboxError } from "./pluginRuntimeErrors";

export interface ActiveSandboxEntry {
  pluginId: string;
  sandbox: PluginSandboxInstance;
  registeredCommands: string[];
  subscribedEvents: string[];
}

export class PluginExecutionHost {
  private readonly sandboxes = new Map<string, ActiveSandboxEntry>();

  constructor(
    private readonly services: PluginHostServices,
    private readonly preferredTransport?: "web-worker" | "node-vm"
  ) {}

  public isLoaded(pluginId: string): boolean {
    return this.sandboxes.has(pluginId);
  }

  public getEntry(pluginId: string): ActiveSandboxEntry | undefined {
    return this.sandboxes.get(pluginId);
  }

  public async loadPlugin(
    plugin: InstalledPlugin,
    activeProjectId?: string
  ): Promise<ActiveSandboxEntry> {
    this.terminatePlugin(plugin.id);

    const entryCode = plugin.runtimeEntryCode ?? "";
    const hostContext = new PluginHostContext(
      plugin.id,
      this.services,
      activeProjectId
    );
    const sandbox = createPluginSandbox(
      plugin.id,
      (method, args) => hostContext.handleRpc(method, args),
      this.preferredTransport
    );

    const { executionId, controller } = this.services.resourceManager.beginExecution(
      plugin.id
    );
    try {
      const initResult = await sandbox.initialize(entryCode, {
        timeoutMs: this.services.resourceManager.limits.executionTimeoutMs,
        signal: controller.signal,
      });

      // Bridge sandbox event subscriptions to the host PluginEventBus
      for (const eventName of initResult.subscribedEvents) {
        this.services.eventBus.subscribe(
          plugin.id,
          eventName as Parameters<typeof this.services.eventBus.subscribe>[1],
          async (envelope) => {
            await sandbox.deliverEvent(
              eventName,
              envelope as unknown as Record<string, unknown>,
              { timeoutMs: this.services.resourceManager.limits.executionTimeoutMs }
            );
          }
        );
      }

      const entry: ActiveSandboxEntry = {
        pluginId: plugin.id,
        sandbox,
        registeredCommands: initResult.registeredCommands,
        subscribedEvents: initResult.subscribedEvents,
      };
      this.sandboxes.set(plugin.id, entry);
      return entry;
    } catch (err: unknown) {
      sandbox.terminate();
      throw err;
    } finally {
      this.services.resourceManager.endExecution(executionId);
    }
  }

  public async invokeHandler(
    pluginId: string,
    handlerName: string,
    payload: Record<string, unknown> = {},
    signal?: AbortSignal
  ): Promise<unknown> {
    const entry = this.sandboxes.get(pluginId);
    if (!entry) {
      throw new PluginSandboxError(
        pluginId,
        `Plugin "${pluginId}" does not have an active isolated runtime.`
      );
    }

    const { executionId, controller } =
      this.services.resourceManager.beginExecution(pluginId);

    const forwardAbort = () => controller.abort(signal?.reason);
    signal?.addEventListener("abort", forwardAbort, { once: true });

    try {
      return await entry.sandbox.invokeCommand(handlerName, payload, {
        timeoutMs: this.services.resourceManager.limits.executionTimeoutMs,
        signal: controller.signal,
      });
    } catch (err: unknown) {
      if (err instanceof Error) {
        err.message = redactSensitiveText(err.message);
      }
      throw err;
    } finally {
      signal?.removeEventListener("abort", forwardAbort);
      this.services.resourceManager.endExecution(executionId);
    }
  }

  public terminatePlugin(pluginId: string): void {
    this.services.resourceManager.cancelAllForPlugin(pluginId);
    this.services.eventBus.unsubscribeAll(pluginId);
    this.services.uiRegistry.unregisterPlugin(pluginId);
    const existing = this.sandboxes.get(pluginId);
    if (existing) {
      existing.sandbox.terminate();
      this.sandboxes.delete(pluginId);
    }
  }

  public terminateAll(): void {
    this.services.resourceManager.cancelAll();
    for (const pluginId of Array.from(this.sandboxes.keys())) {
      this.terminatePlugin(pluginId);
    }
  }
}
