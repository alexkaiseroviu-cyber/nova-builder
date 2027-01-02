import type { NovaStorageAdapter } from "../../storage/storageAdapter";
import { CapabilityEnforcer } from "../capabilities";
import { checkSdkCompatibility } from "../compatibility";
import {
  NOVA_PLUGIN_SDK_VERSION,
  type InstalledPlugin,
  type PluginCommand,
  type PluginEventName,
} from "../contracts";
import type { PluginService } from "../pluginService";
import { PluginUIExtensionRegistry } from "../uiExtensions";
import type {
  HostAiBridge,
  HostNetworkBridge,
  HostVmBridge,
  HostWorkspaceBridge,
  PluginLogEntry,
} from "./pluginContext";
import { PluginEventBus } from "./pluginEventBus";
import { PluginExecutionHost } from "./pluginExecutionHost";
import {
  PluginLifecycleManager,
  type PluginLifecycleRecord,
} from "./pluginLifecycle";
import {
  PluginResourceManager,
  type PluginResourceLimits,
} from "./pluginResourceManager";
import {
  PluginCapabilityDeniedError,
  PluginCompatibilityError,
  PluginRuntimeError,
} from "./pluginRuntimeErrors";

export interface PluginRuntimeOptions {
  storage: NovaStorageAdapter;
  pluginService?: PluginService;
  workspace?: HostWorkspaceBridge;
  ai?: HostAiBridge;
  network?: HostNetworkBridge;
  vm?: HostVmBridge;
  resourceLimits?: Partial<PluginResourceLimits>;
  preferredTransport?: "web-worker" | "node-vm";
}

export interface CommandExecutionResult {
  pluginId: string;
  commandId: string;
  ok: boolean;
  result?: unknown;
  error?: string;
  durationMs: number;
}

/**
 * Top-level NOVA BUILDER Plugin Runtime coordinator.
 * Manages lifecycle, capability enforcement, isolated execution sandboxes,
 * event bus, UI extensions, logs, resource limits, and clean shutdown.
 */
export class PluginRuntime {
  public readonly enforcer = new CapabilityEnforcer();
  public readonly lifecycle = new PluginLifecycleManager();
  public readonly resourceManager: PluginResourceManager;
  public readonly eventBus: PluginEventBus;
  public readonly uiRegistry: PluginUIExtensionRegistry;
  public readonly host: PluginExecutionHost;

  private readonly logs = new Map<string, PluginLogEntry[]>();
  private readonly loadedPlugins = new Map<string, InstalledPlugin>();
  private readonly unsubscribers: (() => void)[] = [];
  private activeProjectId?: string;
  private initialized = false;

  constructor(private readonly options: PluginRuntimeOptions) {
    this.resourceManager = new PluginResourceManager(options.resourceLimits);
    this.eventBus = new PluginEventBus(this.enforcer);
    this.uiRegistry = new PluginUIExtensionRegistry(this.enforcer);
    this.host = new PluginExecutionHost(
      {
        storage: options.storage,
        enforcer: this.enforcer,
        eventBus: this.eventBus,
        resourceManager: this.resourceManager,
        uiRegistry: this.uiRegistry,
        workspace: options.workspace,
        ai: options.ai,
        network: options.network,
        vm: options.vm,
        onLog: (entry) => this.recordLog(entry),
      },
      options.preferredTransport
    );

    if (options.pluginService) {
      const unsub = options.pluginService.onPluginChanged((evt) => {
        if (evt.type === "uninstalled") {
          void this.deactivatePlugin(evt.pluginId);
          this.enforcer.revokePlugin(evt.pluginId);
          this.loadedPlugins.delete(evt.pluginId);
          this.logs.delete(evt.pluginId);
        } else if (evt.type === "permissions-changed") {
          this.enforcer.syncPlugin(evt.plugin);
          this.loadedPlugins.set(evt.plugin.id, structuredClone(evt.plugin));
          if (!evt.plugin.enabled) {
            void this.deactivatePlugin(evt.plugin.id);
          }
        } else if (evt.type === "updated") {
          this.enforcer.syncPlugin(evt.plugin);
          this.loadedPlugins.set(evt.plugin.id, structuredClone(evt.plugin));
          if (!evt.plugin.enabled) {
            void this.deactivatePlugin(evt.plugin.id);
          } else if (
            evt.plugin.runtimeEntryCode &&
            !this.host.isLoaded(evt.plugin.id) &&
            this.lifecycle.getState(evt.plugin.id) !== "active"
          ) {
            void this.activatePlugin(evt.plugin).catch(() => {
              // Fault isolation: activation failure is recorded in lifecycle state.
            });
          }
        } else if (evt.type === "installed") {
          this.enforcer.syncPlugin(evt.plugin);
          this.loadedPlugins.set(evt.plugin.id, structuredClone(evt.plugin));
        }
      });
      this.unsubscribers.push(unsub);
    }
  }

  public isInitialized(): boolean {
    return this.initialized;
  }

  public setActiveProjectId(projectId: string | undefined): void {
    this.activeProjectId = projectId;
  }

  public async initialize(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    const plugins = this.options.pluginService
      ? await this.options.pluginService.listInstalled()
      : await this.options.storage.listPlugins();
    for (const plugin of plugins) {
      this.enforcer.syncPlugin(plugin);
      this.loadedPlugins.set(plugin.id, structuredClone(plugin));
      if (plugin.enabled) {
        try {
          await this.activatePlugin(plugin);
        } catch {
          // Fault isolation: one failing plugin never prevents runtime startup
        }
      }
    }
  }

  public async activatePlugin(
    plugin: InstalledPlugin,
    projectId?: string
  ): Promise<PluginLifecycleRecord> {
    const compat = checkSdkCompatibility(
      plugin.manifest.sdkVersion,
      NOVA_PLUGIN_SDK_VERSION
    );
    if (!compat.compatible) {
      this.lifecycle.transition(plugin.id, "faulted", compat.reason);
      throw new PluginCompatibilityError(
        plugin.id,
        compat.reason ?? "Incompatible SDK version."
      );
    }

    if (!plugin.enabled) {
      throw new PluginCapabilityDeniedError(
        plugin.id,
        "editor.commands.register",
        `Plugin "${plugin.id}" is disabled.`
      );
    }

    this.enforcer.syncPlugin(plugin);
    this.loadedPlugins.set(plugin.id, structuredClone(plugin));
    this.lifecycle.transition(plugin.id, "initializing");

    try {
      // Register manifest-declared UI extensions if plugin has capability
      if (plugin.manifest.uiExtensions) {
        for (const ext of plugin.manifest.uiExtensions) {
          this.uiRegistry.register(plugin.id, {
            id: ext.id,
            point: ext.point,
            title: ext.title,
            description: ext.description,
            commandId: ext.commandId,
            icon: ext.icon,
          });
        }
      }

      // If the plugin includes executable JS entry code, boot it in its isolated sandbox
      if (plugin.runtimeEntryCode && plugin.runtimeEntryCode.trim().length > 0) {
        await this.host.loadPlugin(plugin, projectId ?? this.activeProjectId);
      }

      const rec = this.lifecycle.transition(plugin.id, "active");
      await this.eventBus.emit("plugin.activated", { pluginId: plugin.id });
      return rec;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.host.terminatePlugin(plugin.id);
      this.lifecycle.transition(plugin.id, "faulted", msg);
      throw err;
    }
  }

  public async deactivatePlugin(pluginId: string): Promise<void> {
    const state = this.lifecycle.getState(pluginId);
    if (state === "active") {
      this.lifecycle.transition(pluginId, "deactivating");
    }
    this.host.terminatePlugin(pluginId);
    if (state !== "unloaded") {
      this.lifecycle.transition(pluginId, "unloaded");
    }
    await this.eventBus.emit("plugin.deactivated", { pluginId });
  }

  public terminatePlugin(pluginId: string): void {
    this.host.terminatePlugin(pluginId);
    const state = this.lifecycle.getState(pluginId);
    if (state !== "terminated") {
      this.lifecycle.transition(pluginId, "terminated", "Terminated by host");
    }
  }

  public async executeCommand(
    pluginId: string,
    commandId: string,
    payload: Record<string, unknown> = {},
    signal?: AbortSignal
  ): Promise<CommandExecutionResult> {
    const started = Date.now();
    const plugin = this.loadedPlugins.get(pluginId);
    if (!plugin) {
      throw new PluginRuntimeError(
        "COMMAND_NOT_FOUND",
        pluginId,
        `Plugin "${pluginId}" is not loaded in the runtime.`
      );
    }

    const command: PluginCommand | undefined = plugin.manifest.commands.find(
      (c) => c.id === commandId
    );

    // If it's a runtime-handler command or dynamically registered command in sandbox
    const handlerName =
      command?.action.type === "runtime-handler"
        ? command.action.handler
        : commandId;

    const capCheck = this.enforcer.check(pluginId, "editor.commands.register");
    if (!capCheck.allowed) {
      throw new PluginCapabilityDeniedError(
        pluginId,
        "editor.commands.register",
        capCheck.reason ?? "Command execution denied."
      );
    }

    try {
      const result = await this.host.invokeHandler(
        pluginId,
        handlerName,
        payload,
        signal
      );
      await this.eventBus.emit(
        "command.executed",
        { pluginId, commandId },
        this.activeProjectId
      );
      return {
        pluginId,
        commandId,
        ok: true,
        result,
        durationMs: Date.now() - started,
      };
    } catch (err: unknown) {
      return {
        pluginId,
        commandId,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - started,
      };
    }
  }

  public async emitEvent(
    event: PluginEventName,
    payload: Record<string, unknown>,
    projectId?: string
  ) {
    return this.eventBus.emit(event, payload, projectId ?? this.activeProjectId);
  }

  public getLogs(pluginId?: string): PluginLogEntry[] {
    if (pluginId) {
      return (this.logs.get(pluginId) ?? []).map((l) => ({ ...l }));
    }
    const all: PluginLogEntry[] = [];
    for (const list of this.logs.values()) {
      all.push(...list.map((l) => ({ ...l })));
    }
    return all.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  }

  public clearLogs(pluginId?: string): void {
    if (pluginId) {
      this.logs.delete(pluginId);
    } else {
      this.logs.clear();
    }
  }

  private recordLog(entry: PluginLogEntry): void {
    const list = this.logs.get(entry.pluginId) ?? [];
    list.push(entry);
    const max = this.resourceManager.limits.maxLogEntriesPerPlugin;
    if (list.length > max) {
      list.splice(0, list.length - max);
    }
    this.logs.set(entry.pluginId, list);
  }

  public async shutdown(): Promise<void> {
    this.host.terminateAll();
    for (const pluginId of Array.from(this.loadedPlugins.keys())) {
      const state = this.lifecycle.getState(pluginId);
      if (state === "active") {
        this.lifecycle.transition(pluginId, "deactivating");
      }
      const next = this.lifecycle.getState(pluginId);
      if (next !== "unloaded" && next !== "terminated") {
        this.lifecycle.transition(pluginId, "unloaded");
      }
    }
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.initialized = false;
  }
}
