import {
  APPROVED_PLUGIN_EVENTS,
  type CapabilityCategory,
  type CapabilityRisk,
  type InstalledPlugin,
  type PluginEventName,
  type PluginManifest,
  type PluginPermission,
  pluginHasPermission,
} from "./contracts";

export interface CapabilityPolicyContext {
  path?: string;
  url?: string;
  event?: string;
  bytes?: number;
}

export interface CapabilityPolicyResult {
  allowed: boolean;
  reason?: string;
}

export interface CapabilityDescriptor {
  id: PluginPermission;
  category: CapabilityCategory;
  label: string;
  description: string;
  risk: CapabilityRisk;
  requiresExplicitGrant: boolean;
  validatePolicy: (
    manifest: PluginManifest,
    context?: CapabilityPolicyContext
  ) => CapabilityPolicyResult;
}

const PRIVATE_HOST_PATTERNS: readonly RegExp[] = [
  /^localhost$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^0\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^\[?::1\]?$/i,
  /^\[?fe80:/i,
  /^\[?fc00:/i,
  /^\[?fd/i,
  /\.local$/i,
  /\.internal$/i,
];

export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  if (!normalized) return true;
  return PRIVATE_HOST_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function validateSafeWorkspacePath(path: string): CapabilityPolicyResult {
  if (
    !path ||
    path.length > 240 ||
    path.startsWith("/") ||
    path.includes("\\") ||
    path.includes("\0") ||
    path.includes(":")
  ) {
    return { allowed: false, reason: "Path must be a safe project-relative path." };
  }
  const segments = path.split("/");
  if (
    segments.some(
      (segment) =>
        !segment ||
        segment === "." ||
        segment === ".." ||
        segment.startsWith(".env") ||
        segment === ".git" ||
        segment === "node_modules" ||
        segment === ".nova-data"
    )
  ) {
    return {
      allowed: false,
      reason: "Path targets a restricted or traversal segment.",
    };
  }
  return { allowed: true };
}

export function validateAllowlistedHttpsUrl(
  manifest: PluginManifest,
  rawUrl: string
): CapabilityPolicyResult {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { allowed: false, reason: "URL is malformed." };
  }
  if (parsed.protocol !== "https:") {
    return { allowed: false, reason: "Only HTTPS endpoints are permitted." };
  }
  if (parsed.username || parsed.password) {
    return { allowed: false, reason: "URLs with embedded credentials are forbidden." };
  }
  if (isPrivateOrLoopbackHost(parsed.hostname)) {
    return {
      allowed: false,
      reason: "Requests to localhost, loopback, or private network addresses are blocked.",
    };
  }
  const allowlist = manifest.networkAllowlist ?? [];
  if (allowlist.length === 0) {
    return {
      allowed: false,
      reason: "Plugin has not declared any approved HTTPS endpoints in networkAllowlist.",
    };
  }
  const normalizedTarget = parsed.origin + parsed.pathname;
  const matched = allowlist.some((entry) => {
    try {
      const allowedUrl = new URL(entry);
      if (allowedUrl.protocol !== "https:") return false;
      if (allowedUrl.origin !== parsed.origin) return false;
      const prefix = allowedUrl.pathname.endsWith("/")
        ? allowedUrl.pathname
        : allowedUrl.pathname;
      return normalizedTarget.startsWith(allowedUrl.origin + prefix);
    } catch {
      return false;
    }
  });
  if (!matched) {
    return {
      allowed: false,
      reason: `URL "${parsed.origin}${parsed.pathname}" is not in the plugin's approved networkAllowlist.`,
    };
  }
  return { allowed: true };
}

const allowAlways = (): CapabilityPolicyResult => ({ allowed: true });

export const CAPABILITY_CATALOG: Record<PluginPermission, CapabilityDescriptor> = {
  "workspace.metadata.read": {
    id: "workspace.metadata.read",
    category: "Workspace",
    label: "Read project metadata",
    description: "Read the active project's name, template, and safe file path list.",
    risk: "low",
    requiresExplicitGrant: true,
    validatePolicy: allowAlways,
  },
  "workspace.files.create": {
    id: "workspace.files.create",
    category: "Workspace",
    label: "Create project files",
    description: "Create new project-relative files inside the active project without overwriting existing files.",
    risk: "medium",
    requiresExplicitGrant: true,
    validatePolicy: (_manifest, ctx) =>
      ctx?.path ? validateSafeWorkspacePath(ctx.path) : { allowed: true },
  },
  "workspace.files.write": {
    id: "workspace.files.write",
    category: "Workspace",
    label: "Create project files (v1)",
    description: "Phase 12 compatible permission to create project-relative files in the active project.",
    risk: "medium",
    requiresExplicitGrant: true,
    validatePolicy: (_manifest, ctx) =>
      ctx?.path ? validateSafeWorkspacePath(ctx.path) : { allowed: true },
  },
  "workspace.files.modify": {
    id: "workspace.files.modify",
    category: "Workspace",
    label: "Modify approved project files",
    description: "Update existing safe project-relative files inside the active project.",
    risk: "high",
    requiresExplicitGrant: true,
    validatePolicy: (_manifest, ctx) =>
      ctx?.path ? validateSafeWorkspacePath(ctx.path) : { allowed: true },
  },
  "editor.panels.register": {
    id: "editor.panels.register",
    category: "Editor",
    label: "Register editor panels",
    description: "Contribute declarative panels, inspectors, and workspace tools.",
    risk: "low",
    requiresExplicitGrant: true,
    validatePolicy: allowAlways,
  },
  "editor.commands.register": {
    id: "editor.commands.register",
    category: "Editor",
    label: "Register editor commands",
    description: "Register and run sandboxed plugin commands.",
    risk: "medium",
    requiresExplicitGrant: true,
    validatePolicy: allowAlways,
  },
  "ai.generation.request": {
    id: "ai.generation.request",
    category: "AI",
    label: "Request AI generation",
    description: "Request bounded AI generation through NOVA's approved host API without accessing provider keys.",
    risk: "high",
    requiresExplicitGrant: true,
    validatePolicy: allowAlways,
  },
  "ai.models.read": {
    id: "ai.models.read",
    category: "AI",
    label: "Access permitted model metadata",
    description: "Read non-sensitive metadata about configured AI providers and models.",
    risk: "low",
    requiresExplicitGrant: true,
    validatePolicy: allowAlways,
  },
  "storage.plugin.rw": {
    id: "storage.plugin.rw",
    category: "Storage",
    label: "Store plugin-owned persistent data",
    description: "Read and write quota-bounded key-value data strictly isolated to this plugin.",
    risk: "low",
    requiresExplicitGrant: true,
    validatePolicy: (_manifest, ctx) => {
      if (ctx?.bytes !== undefined && ctx.bytes > 64 * 1024) {
        return { allowed: false, reason: "Single storage entry exceeds 64 KB quota." };
      }
      return { allowed: true };
    },
  },
  "network.https.fetch": {
    id: "network.https.fetch",
    category: "Network",
    label: "Access approved HTTPS endpoints",
    description: "Perform HTTPS requests restricted to explicitly declared allowlisted endpoints.",
    risk: "high",
    requiresExplicitGrant: true,
    validatePolicy: (manifest, ctx) => {
      if (!ctx?.url) {
        return { allowed: false, reason: "Target URL is required for network policy check." };
      }
      return validateAllowlistedHttpsUrl(manifest, ctx.url);
    },
  },
  "ui.toolbar.register": {
    id: "ui.toolbar.register",
    category: "UI",
    label: "Register toolbar actions",
    description: "Add controlled action buttons to the workspace toolbar.",
    risk: "low",
    requiresExplicitGrant: true,
    validatePolicy: allowAlways,
  },
  "ui.contextMenu.register": {
    id: "ui.contextMenu.register",
    category: "UI",
    label: "Register contextual menus",
    description: "Add controlled actions to workspace contextual menus.",
    risk: "low",
    requiresExplicitGrant: true,
    validatePolicy: allowAlways,
  },
  "events.subscribe": {
    id: "events.subscribe",
    category: "Events",
    label: "Subscribe to approved application events",
    description: "Receive sanitized notifications for approved workspace and plugin lifecycle events.",
    risk: "low",
    requiresExplicitGrant: true,
    validatePolicy: (manifest, ctx) => {
      if (!ctx?.event) return { allowed: true };
      if (!APPROVED_PLUGIN_EVENTS.includes(ctx.event as PluginEventName)) {
        return { allowed: false, reason: `Event "${ctx.event}" is not an approved plugin event.` };
      }
      const declaredEvents = manifest.events ?? [];
      if (declaredEvents.length > 0 && !declaredEvents.includes(ctx.event as PluginEventName)) {
        return {
          allowed: false,
          reason: `Event "${ctx.event}" is not declared in the plugin manifest's events list.`,
        };
      }
      return { allowed: true };
    },
  },
  "clipboard.write": {
    id: "clipboard.write",
    category: "System",
    label: "Write to clipboard",
    description: "Copy bounded text payloads to the system clipboard.",
    risk: "low",
    requiresExplicitGrant: true,
    validatePolicy: allowAlways,
  },
  "external.open": {
    id: "external.open",
    category: "System",
    label: "Open external HTTPS links",
    description: "Open validated HTTPS URLs in a new browser tab.",
    risk: "medium",
    requiresExplicitGrant: true,
    validatePolicy: (_manifest, ctx) => {
      if (!ctx?.url) return { allowed: true };
      try {
        const parsed = new URL(ctx.url);
        if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
          return { allowed: false, reason: "Only credential-free HTTPS URLs may be opened." };
        }
        return { allowed: true };
      } catch {
        return { allowed: false, reason: "Invalid URL." };
      }
    },
  },
  // ===== VM capabilities =====
  "vm.machines.read": {
    id: "vm.machines.read",
    category: "VM",
    label: "List virtual machines",
    description: "Read the list of OMNIEMU virtual machines and their status.",
    risk: "low",
    requiresExplicitGrant: true,
    validatePolicy: allowAlways,
  },
  "vm.machine.read": {
    id: "vm.machine.read",
    category: "VM",
    label: "Inspect virtual machine",
    description: "Read details of a specific virtual machine.",
    risk: "low",
    requiresExplicitGrant: true,
    validatePolicy: allowAlways,
  },
  "vm.registers.read": {
    id: "vm.registers.read",
    category: "VM",
    label: "Read CPU registers",
    description: "Read CPU register values from a virtual machine.",
    risk: "low",
    requiresExplicitGrant: true,
    validatePolicy: allowAlways,
  },
  "vm.memory.read": {
    id: "vm.memory.read",
    category: "VM",
    label: "Read virtual memory",
    description: "Read memory contents from a virtual machine (max 4KB per call).",
    risk: "low",
    requiresExplicitGrant: true,
    validatePolicy: allowAlways,
  },
  "vm.disk.read": {
    id: "vm.disk.read",
    category: "VM",
    label: "List virtual disk files",
    description: "List files on a virtual machine's disk.",
    risk: "low",
    requiresExplicitGrant: true,
    validatePolicy: allowAlways,
  },
  "vm.snapshots.read": {
    id: "vm.snapshots.read",
    category: "VM",
    label: "List machine snapshots",
    description: "List snapshots for a virtual machine.",
    risk: "low",
    requiresExplicitGrant: true,
    validatePolicy: allowAlways,
  },
  "vm.machine.create": {
    id: "vm.machine.create",
    category: "VM",
    label: "Create virtual machine",
    description: "Create a new OMNIEMU virtual machine.",
    risk: "medium",
    requiresExplicitGrant: true,
    validatePolicy: allowAlways,
  },
  "vm.machine.delete": {
    id: "vm.machine.delete",
    category: "VM",
    label: "Delete virtual machine",
    description: "Permanently delete a virtual machine and its data.",
    risk: "high",
    requiresExplicitGrant: true,
    validatePolicy: allowAlways,
  },
  "vm.machine.power": {
    id: "vm.machine.power",
    category: "VM",
    label: "Power on/off virtual machine",
    description: "Power on or off a virtual machine.",
    risk: "medium",
    requiresExplicitGrant: true,
    validatePolicy: allowAlways,
  },
  "vm.machine.reset": {
    id: "vm.machine.reset",
    category: "VM",
    label: "Reset virtual machine",
    description: "Reset a virtual machine to its firmware state.",
    risk: "high",
    requiresExplicitGrant: true,
    validatePolicy: allowAlways,
  },
  "vm.machine.pause": {
    id: "vm.machine.pause",
    category: "VM",
    label: "Pause/resume virtual machine",
    description: "Pause or resume execution of a virtual machine.",
    risk: "medium",
    requiresExplicitGrant: true,
    validatePolicy: allowAlways,
  },
  "vm.snapshots.create": {
    id: "vm.snapshots.create",
    category: "VM",
    label: "Create machine snapshot",
    description: "Create a snapshot of a virtual machine's state.",
    risk: "medium",
    requiresExplicitGrant: true,
    validatePolicy: allowAlways,
  },
  "vm.snapshots.delete": {
    id: "vm.snapshots.delete",
    category: "VM",
    label: "Delete machine snapshot",
    description: "Permanently delete a virtual machine snapshot.",
    risk: "high",
    requiresExplicitGrant: true,
    validatePolicy: allowAlways,
  },
  "vm.snapshots.restore": {
    id: "vm.snapshots.restore",
    category: "VM",
    label: "Restore machine snapshot",
    description: "Restore a virtual machine to a previous snapshot state.",
    risk: "high",
    requiresExplicitGrant: true,
    validatePolicy: allowAlways,
  },
};

export function getCapabilityDescriptor(id: PluginPermission): CapabilityDescriptor {
  return CAPABILITY_CATALOG[id];
}

export function listAllCapabilities(): CapabilityDescriptor[] {
  return Object.values(CAPABILITY_CATALOG);
}

export interface CapabilityCheckResult {
  allowed: boolean;
  capability: PluginPermission;
  reason?: string;
}

/**
 * Runtime capability enforcer that maintains live plugin grant snapshots.
 * Updating or revoking permissions immediately invalidates previous grants.
 */
export class CapabilityEnforcer {
  private readonly plugins = new Map<string, InstalledPlugin>();
  private readonly listeners = new Set<(pluginId: string) => void>();

  public syncPlugin(plugin: InstalledPlugin): void {
    this.plugins.set(plugin.id, structuredClone(plugin));
    this.notify(plugin.id);
  }

  public revokePlugin(pluginId: string): void {
    this.plugins.delete(pluginId);
    this.notify(pluginId);
  }

  public onGrantsChanged(listener: (pluginId: string) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public check(
    pluginId: string,
    capability: PluginPermission,
    context?: CapabilityPolicyContext
  ): CapabilityCheckResult {
    const plugin = this.plugins.get(pluginId);
    if (!plugin) {
      return {
        allowed: false,
        capability,
        reason: `Plugin "${pluginId}" is not registered in the active runtime.`,
      };
    }
    if (!plugin.enabled) {
      return {
        allowed: false,
        capability,
        reason: `Plugin "${pluginId}" is disabled.`,
      };
    }
    if (!pluginHasPermission(plugin, capability)) {
      return {
        allowed: false,
        capability,
        reason: `Plugin "${pluginId}" does not hold active grant for capability "${capability}".`,
      };
    }
    const descriptor = CAPABILITY_CATALOG[capability];
    const policy = descriptor.validatePolicy(plugin.manifest, context);
    if (!policy.allowed) {
      return {
        allowed: false,
        capability,
        reason: policy.reason ?? `Policy denied capability "${capability}".`,
      };
    }
    return { allowed: true, capability };
  }

  private notify(pluginId: string): void {
    for (const listener of this.listeners) {
      listener(pluginId);
    }
  }
}
