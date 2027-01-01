import type { PluginPermission, PluginUIExtensionPoint } from "./contracts";
import type { CapabilityEnforcer } from "./capabilities";
import { PluginCapabilityDeniedError } from "./runtime/pluginRuntimeErrors";

/**
 * Safe declarative UI block schema.
 * Plugins NEVER supply raw HTML, scripts, or arbitrary DOM nodes.
 * Every block is rendered by NOVA BUILDER's native React components.
 */
export type PluginUIBlock =
  | { type: "heading"; text: string }
  | { type: "text"; text: string; tone?: "default" | "muted" | "success" | "warning" | "error" }
  | { type: "badge"; label: string; tone?: "default" | "info" | "success" | "warning" }
  | { type: "key-value"; items: { key: string; value: string }[] }
  | { type: "list"; items: string[] }
  | { type: "code"; language?: string; code: string }
  | { type: "action-button"; label: string; commandId: string; args?: Record<string, unknown> }
  | { type: "divider" };

export interface PluginUIContribution {
  id: string;
  pluginId: string;
  point: PluginUIExtensionPoint;
  title: string;
  description?: string;
  commandId?: string;
  icon?: string;
  blocks?: PluginUIBlock[];
  registeredAt: string;
}

const VALID_POINTS: readonly PluginUIExtensionPoint[] = [
  "editor-panel",
  "workspace-tool",
  "toolbar-command",
  "context-menu-action",
  "project-inspector",
  "property-panel",
  "developer-utility",
];

function requiredCapabilityForPoint(point: PluginUIExtensionPoint): PluginPermission {
  switch (point) {
    case "toolbar-command":
      return "ui.toolbar.register";
    case "context-menu-action":
      return "ui.contextMenu.register";
    default:
      return "editor.panels.register";
  }
}

function sanitizeText(input: unknown, maxLen: number): string {
  if (typeof input !== "string") return "";
  return input.slice(0, maxLen);
}

export function sanitizeUIBlocks(rawBlocks: unknown): PluginUIBlock[] {
  if (!Array.isArray(rawBlocks)) return [];
  const safe: PluginUIBlock[] = [];
  for (const raw of rawBlocks.slice(0, 40)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const block = raw as Record<string, unknown>;
    switch (block.type) {
      case "heading":
        safe.push({ type: "heading", text: sanitizeText(block.text, 120) });
        break;
      case "text":
        safe.push({
          type: "text",
          text: sanitizeText(block.text, 2000),
          tone:
            block.tone === "muted" ||
            block.tone === "success" ||
            block.tone === "warning" ||
            block.tone === "error"
              ? block.tone
              : "default",
        });
        break;
      case "badge":
        safe.push({
          type: "badge",
          label: sanitizeText(block.label, 48),
          tone:
            block.tone === "info" ||
            block.tone === "success" ||
            block.tone === "warning"
              ? block.tone
              : "default",
        });
        break;
      case "key-value":
        if (Array.isArray(block.items)) {
          safe.push({
            type: "key-value",
            items: block.items
              .slice(0, 30)
              .filter(
                (i): i is Record<string, unknown> =>
                  Boolean(i) && typeof i === "object" && !Array.isArray(i)
              )
              .map((i) => ({
                key: sanitizeText(i.key, 64),
                value: sanitizeText(i.value, 512),
              })),
          });
        }
        break;
      case "list":
        if (Array.isArray(block.items)) {
          safe.push({
            type: "list",
            items: block.items.slice(0, 50).map((i) => sanitizeText(i, 240)),
          });
        }
        break;
      case "code":
        safe.push({
          type: "code",
          language: sanitizeText(block.language, 32) || "text",
          code: sanitizeText(block.code, 16_000),
        });
        break;
      case "action-button":
        safe.push({
          type: "action-button",
          label: sanitizeText(block.label, 64),
          commandId: sanitizeText(block.commandId, 64),
          ...(block.args && typeof block.args === "object" && !Array.isArray(block.args)
            ? { args: structuredClone(block.args as Record<string, unknown>) }
            : {}),
        });
        break;
      case "divider":
        safe.push({ type: "divider" });
        break;
    }
  }
  return safe;
}

export class PluginUIExtensionRegistry {
  private readonly contributions = new Map<string, PluginUIContribution>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly enforcer: CapabilityEnforcer) {}

  public register(
    pluginId: string,
    input: {
      id: string;
      point: PluginUIExtensionPoint;
      title: string;
      description?: string;
      commandId?: string;
      icon?: string;
      blocks?: unknown;
    }
  ): PluginUIContribution {
    if (!VALID_POINTS.includes(input.point)) {
      throw new Error(`Unsupported UI extension point: ${String(input.point)}`);
    }

    const requiredCap = requiredCapabilityForPoint(input.point);
    const check = this.enforcer.check(pluginId, requiredCap);
    if (!check.allowed) {
      throw new PluginCapabilityDeniedError(
        pluginId,
        requiredCap,
        check.reason ?? `UI registration denied for "${input.point}".`
      );
    }

    const key = `${pluginId}:${input.id}`;
    const contribution: PluginUIContribution = {
      id: sanitizeText(input.id, 64),
      pluginId,
      point: input.point,
      title: sanitizeText(input.title, 80),
      ...(input.description ? { description: sanitizeText(input.description, 240) } : {}),
      ...(input.commandId ? { commandId: sanitizeText(input.commandId, 64) } : {}),
      ...(input.icon ? { icon: sanitizeText(input.icon, 32) } : {}),
      ...(input.blocks ? { blocks: sanitizeUIBlocks(input.blocks) } : {}),
      registeredAt: new Date().toISOString(),
    };

    this.contributions.set(key, contribution);
    this.notify();
    return structuredClone(contribution);
  }

  public unregisterPlugin(pluginId: string): void {
    let changed = false;
    for (const [key, item] of this.contributions.entries()) {
      if (item.pluginId === pluginId) {
        this.contributions.delete(key);
        changed = true;
      }
    }
    if (changed) this.notify();
  }

  public list(point?: PluginUIExtensionPoint): PluginUIContribution[] {
    const all = Array.from(this.contributions.values());
    const filtered = point ? all.filter((c) => c.point === point) : all;
    return filtered.map((c) => structuredClone(c));
  }

  public listForPlugin(pluginId: string): PluginUIContribution[] {
    return Array.from(this.contributions.values())
      .filter((c) => c.pluginId === pluginId)
      .map((c) => structuredClone(c));
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}
