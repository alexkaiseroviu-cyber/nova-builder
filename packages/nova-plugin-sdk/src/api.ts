import {
  NovaSdkError,
  type NovaActionDefinition,
  type NovaCapabilityId,
  type NovaEventEnvelope,
  type NovaEventName,
  type NovaPanelDefinition,
  type NovaPluginContext,
  type NovaPluginDefinition,
  type NovaPluginLogger,
  type NovaWorkspaceContext,
} from "./types";

/**
 * Declares a typed NOVA BUILDER plugin with manifest metadata and lifecycle hooks.
 */
export function defineNovaPlugin(definition: NovaPluginDefinition): NovaPluginDefinition {
  if (!definition.manifest.id || !definition.manifest.version) {
    throw new NovaSdkError(
      "INVALID_DEFINITION",
      "Plugin definition must include a manifest with id and version."
    );
  }
  return Object.freeze(definition);
}

/**
 * Registers an executable command handler inside the plugin's isolated runtime.
 */
export function registerCommand(
  ctx: NovaPluginContext,
  commandId: string,
  handler: (payload: Record<string, unknown>) => unknown | Promise<unknown>
): void {
  if (!commandId.trim()) {
    throw new NovaSdkError("INVALID_COMMAND", "commandId must be non-empty.");
  }
  ctx.registerCommand(commandId, handler);
}

/**
 * Contributes a declarative panel, inspector, or workspace tool to NOVA BUILDER.
 * Requires the "editor.panels.register" capability.
 */
export async function registerPanel(
  ctx: NovaPluginContext,
  panel: NovaPanelDefinition
): Promise<void> {
  await ctx.ui.register({
    id: panel.id,
    point: panel.point,
    title: panel.title,
    description: panel.description,
    icon: panel.icon,
    blocks: panel.blocks,
  });
}

/**
 * Contributes a toolbar or contextual menu action bound to a registered command.
 * Requires "ui.toolbar.register" or "ui.contextMenu.register".
 */
export async function registerAction(
  ctx: NovaPluginContext,
  action: NovaActionDefinition
): Promise<void> {
  await ctx.ui.register({
    id: action.id,
    point: action.point,
    title: action.title,
    description: action.description,
    commandId: action.commandId,
    icon: action.icon,
  });
}

/**
 * Subscribes to an approved NOVA BUILDER application event.
 * Requires the "events.subscribe" capability and event declaration in the manifest.
 */
export async function subscribeToEvent(
  ctx: NovaPluginContext,
  event: NovaEventName,
  handler: (envelope: NovaEventEnvelope) => void | Promise<void>
): Promise<void> {
  await ctx.onEvent(event, handler);
}

/**
 * Reads safe, non-sensitive metadata for the active NOVA BUILDER project.
 * Requires "workspace.metadata.read".
 */
export async function getWorkspaceContext(
  ctx: NovaPluginContext
): Promise<NovaWorkspaceContext | null> {
  return ctx.workspace.getMetadata();
}

/**
 * Probes whether a capability is actively granted by performing a non-destructive
 * policy assertion. Note: capabilities must always be declared in the manifest and
 * approved by the user — plugins cannot self-escalate permissions at runtime.
 */
export async function requestCapability(
  ctx: NovaPluginContext,
  capability: NovaCapabilityId
): Promise<{ granted: boolean; capability: NovaCapabilityId; reason?: string }> {
  try {
    switch (capability) {
      case "workspace.metadata.read":
        await ctx.workspace.getMetadata();
        return { granted: true, capability };
      case "storage.plugin.rw":
        await ctx.storage.listKeys();
        return { granted: true, capability };
      case "ai.models.read":
        await ctx.ai.listModels();
        return { granted: true, capability };
      default:
        return {
          granted: false,
          capability,
          reason:
            "Capability requires explicit user approval in the plugin manifest and is enforced on each operation.",
        };
    }
  } catch (err: unknown) {
    return {
      granted: false,
      capability,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Creates a structured logger that routes through the host's redacting log pipeline.
 */
export function createPluginLogger(ctx: NovaPluginContext): NovaPluginLogger {
  return {
    debug: async (message, data) => {
      await ctx.log("debug", message, data);
    },
    info: async (message, data) => {
      await ctx.log("info", message, data);
    },
    warn: async (message, data) => {
      await ctx.log("warn", message, data);
    },
    error: async (message, data) => {
      await ctx.log("error", message, data);
    },
  };
}
