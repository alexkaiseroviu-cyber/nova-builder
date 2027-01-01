import {
  NOVA_PLUGIN_SDK_VERSION,
  NovaSdkError,
  type NovaCapabilityId,
  type NovaEventEnvelope,
  type NovaEventName,
  type NovaPluginContext,
  type NovaWorkspaceContext,
} from "./types";

export interface TestPluginHostOptions {
  pluginId: string;
  grantedCapabilities: readonly NovaCapabilityId[];
  workspace?: NovaWorkspaceContext | null;
}

export interface TestPluginHost {
  context: NovaPluginContext;
  logs: { level: string; message: string; data?: unknown }[];
  createdFiles: { path: string; content: string }[];
  modifiedFiles: { path: string; content: string }[];
  registeredUI: Record<string, unknown>[];
  invokeCommand(id: string, payload?: Record<string, unknown>): Promise<unknown>;
  emitEvent(event: NovaEventName, payload: Record<string, unknown>): Promise<void>;
}

/**
 * Lightweight in-memory test harness for third-party plugin authors to unit test
 * their plugin logic and capability handling locally before packaging.
 */
export function createTestPluginHost(options: TestPluginHostOptions): TestPluginHost {
  const grants = new Set(options.grantedCapabilities);
  const storage = new Map<string, string>();
  const commands = new Map<
    string,
    (payload: Record<string, unknown>) => unknown | Promise<unknown>
  >();
  const eventHandlers = new Map<
    NovaEventName,
    ((env: NovaEventEnvelope) => void | Promise<void>)[]
  >();

  const logs: { level: string; message: string; data?: unknown }[] = [];
  const createdFiles: { path: string; content: string }[] = [];
  const modifiedFiles: { path: string; content: string }[] = [];
  const registeredUI: Record<string, unknown>[] = [];

  const requireCap = (cap: NovaCapabilityId) => {
    if (!grants.has(cap)) {
      throw new NovaSdkError("CAPABILITY_DENIED", `Capability "${cap}" is not granted.`);
    }
  };

  const context: NovaPluginContext = {
    pluginId: options.pluginId,
    sdkVersion: NOVA_PLUGIN_SDK_VERSION,
    log: async (level, message, data) => {
      logs.push({ level, message, data });
      return { ok: true };
    },
    workspace: {
      getMetadata: async () => {
        requireCap("workspace.metadata.read");
        return options.workspace ?? null;
      },
      createFile: async (path, content) => {
        requireCap("workspace.files.create");
        createdFiles.push({ path, content });
        return { created: true, path };
      },
      modifyFile: async (path, content) => {
        requireCap("workspace.files.modify");
        modifiedFiles.push({ path, content });
        return { modified: true, path };
      },
    },
    storage: {
      get: async (key) => {
        requireCap("storage.plugin.rw");
        return storage.get(key) ?? null;
      },
      set: async (key, value) => {
        requireCap("storage.plugin.rw");
        storage.set(key, value);
        return { ok: true };
      },
      delete: async (key) => {
        requireCap("storage.plugin.rw");
        storage.delete(key);
        return { ok: true };
      },
      listKeys: async () => {
        requireCap("storage.plugin.rw");
        return Array.from(storage.keys()).sort();
      },
    },
    network: {
      fetch: async () => {
        requireCap("network.https.fetch");
        throw new NovaSdkError(
          "NETWORK_NOT_MOCKED",
          "Configure a network handler or run inside NOVA PluginRuntime for HTTPS requests."
        );
      },
    },
    ai: {
      listModels: async () => {
        requireCap("ai.models.read");
        return [];
      },
      generate: async () => {
        requireCap("ai.generation.request");
        throw new NovaSdkError(
          "AI_NOT_CONFIGURED",
          "Run inside NOVA PluginRuntime with an AI bridge to test generation."
        );
      },
    },
    ui: {
      register: async (contribution) => {
        const cap: NovaCapabilityId =
          contribution.point === "toolbar-command"
            ? "ui.toolbar.register"
            : contribution.point === "context-menu-action"
              ? "ui.contextMenu.register"
              : "editor.panels.register";
        requireCap(cap);
        registeredUI.push(contribution as unknown as Record<string, unknown>);
        return contribution;
      },
    },
    registerCommand: (id, handler) => {
      commands.set(id, handler);
    },
    onEvent: async (event, handler) => {
      requireCap("events.subscribe");
      const list = eventHandlers.get(event) ?? [];
      list.push(handler);
      eventHandlers.set(event, list);
    },
  };

  return {
    context,
    logs,
    createdFiles,
    modifiedFiles,
    registeredUI,
    invokeCommand: async (id, payload = {}) => {
      const fn = commands.get(id);
      if (!fn) throw new NovaSdkError("COMMAND_NOT_FOUND", `Command "${id}" not found.`);
      return fn(payload);
    },
    emitEvent: async (event, payload) => {
      const list = eventHandlers.get(event) ?? [];
      const env: NovaEventEnvelope = {
        event,
        timestamp: new Date().toISOString(),
        payload,
      };
      for (const fn of list) {
        await fn(env);
      }
    },
  };
}
