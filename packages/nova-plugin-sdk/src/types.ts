export const NOVA_PLUGIN_SDK_VERSION = "1.0.0" as const;

export type NovaCapabilityId =
  | "workspace.files.write"
  | "clipboard.write"
  | "external.open"
  | "workspace.metadata.read"
  | "workspace.files.create"
  | "workspace.files.modify"
  | "editor.panels.register"
  | "editor.commands.register"
  | "ai.generation.request"
  | "ai.models.read"
  | "storage.plugin.rw"
  | "network.https.fetch"
  | "ui.toolbar.register"
  | "ui.contextMenu.register"
  | "events.subscribe"
  // VM capabilities - read-only inspection
  | "vm.machines.read"
  | "vm.machine.read"
  | "vm.registers.read"
  | "vm.memory.read"
  | "vm.disk.read"
  | "vm.snapshots.read"
  | "vm.status.read"
  // VM capabilities - lifecycle operations (require approval)
  | "vm.machine.create"
  | "vm.machine.delete"
  | "vm.machine.power"
  | "vm.machine.reset"
  | "vm.machine.pause"
  | "vm.snapshots.create"
  | "vm.snapshots.delete"
  | "vm.snapshots.restore"
  | "vm.disk.write";

export type NovaEventName =
  | "project.opened"
  | "project.saved"
  | "file.created"
  | "file.updated"
  | "file.deleted"
  | "command.executed"
  | "plugin.activated"
  | "plugin.deactivated"
  // VM events
  | "vm.machine.created"
  | "vm.machine.deleted"
  | "vm.machine.stateChanged"
  | "vm.snapshot.created"
  | "vm.snapshot.restored";

export type NovaUIExtensionPoint =
  | "editor-panel"
  | "workspace-tool"
  | "toolbar-command"
  | "context-menu-action"
  | "project-inspector"
  | "property-panel"
  | "developer-utility";

export type NovaPluginCategory =
  | "productivity"
  | "editor"
  | "ai"
  | "ui"
  | "testing"
  | "deployment"
  | "developer-tools"
  | "other";

export type NovaUIBlock =
  | { type: "heading"; text: string }
  | { type: "text"; text: string; tone?: "default" | "muted" | "success" | "warning" | "error" }
  | { type: "badge"; label: string; tone?: "default" | "info" | "success" | "warning" }
  | { type: "key-value"; items: { key: string; value: string }[] }
  | { type: "list"; items: string[] }
  | { type: "code"; language?: string; code: string }
  | { type: "action-button"; label: string; commandId: string; args?: Record<string, unknown> }
  | { type: "divider" };

export interface NovaCommandDefinition {
  id: string;
  name: string;
  description: string;
  handler: string;
}

export interface NovaPanelDefinition {
  id: string;
  point: Exclude<NovaUIExtensionPoint, "toolbar-command" | "context-menu-action">;
  title: string;
  description?: string;
  icon?: string;
  blocks: NovaUIBlock[];
}

export interface NovaActionDefinition {
  id: string;
  point: "toolbar-command" | "context-menu-action";
  title: string;
  description?: string;
  commandId: string;
  icon?: string;
}

export interface NovaPluginManifestV2 {
  manifestVersion: 2;
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  sdkVersion: string;
  homepage?: string;
  entry?: string;
  category?: NovaPluginCategory;
  permissions: NovaCapabilityId[];
  networkAllowlist?: string[];
  events?: NovaEventName[];
  commands: {
    id: string;
    name: string;
    description: string;
    action: { type: "runtime-handler"; handler: string };
  }[];
  uiExtensions?: {
    id: string;
    point: NovaUIExtensionPoint;
    title: string;
    description?: string;
    commandId?: string;
    icon?: string;
  }[];
}

export interface NovaWorkspaceContext {
  projectId: string;
  name: string;
  template: string;
  filePaths: string[];
}

export interface NovaEventEnvelope {
  event: NovaEventName;
  timestamp: string;
  projectId?: string;
  payload: Record<string, unknown>;
}

export interface NovaModelMetadata {
  providerId: string;
  providerLabel: string;
  model: string;
}

export type NovaLogLevel = "debug" | "info" | "warn" | "error";

// VM Types for plugin inspection
export type NovaVmMachineStatus = "stopped" | "running" | "paused" | "halted" | "fault";

export interface NovaVmMachineInfo {
  id: string;
  name: string;
  status: NovaVmMachineStatus;
  ramKB: number;
  diskKB: number;
  width: number;
  height: number;
  pc: number;
  cycles: number;
  halted: boolean;
  trap: string | null;
}

export interface NovaVmRegisterInfo {
  index: number;
  name: string;
  value: number;
}

export interface NovaVmSnapshotInfo {
  id: string;
  machineId: string;
  name: string;
  timestamp: number;
}

export interface NovaVmDiskFile {
  name: string;
  size: number;
}

export interface NovaPluginLogger {
  debug(message: string, data?: unknown): Promise<void>;
  info(message: string, data?: unknown): Promise<void>;
  warn(message: string, data?: unknown): Promise<void>;
  error(message: string, data?: unknown): Promise<void>;
}

/**
 * Capability-bounded runtime bridge provided to plugins inside the isolated sandbox.
 * Never exposes internal host services, credentials, or privileged globals.
 */
export interface NovaPluginContext {
  readonly pluginId: string;
  readonly sdkVersion: string;
  log(level: NovaLogLevel, message: string, data?: unknown): Promise<unknown>;
  workspace: {
    getMetadata(): Promise<NovaWorkspaceContext | null>;
    createFile(path: string, content: string): Promise<{ created: boolean; path: string }>;
    modifyFile(path: string, content: string): Promise<{ modified: boolean; path: string }>;
  };
  storage: {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<{ ok: boolean }>;
    delete(key: string): Promise<{ ok: boolean }>;
    listKeys(): Promise<string[]>;
  };
  network: {
    fetch(
      url: string,
      options?: { method?: "GET" | "POST"; headers?: Record<string, string>; body?: string }
    ): Promise<{ status: number; body: string }>;
  };
  ai: {
    listModels(): Promise<NovaModelMetadata[]>;
    generate(prompt: string): Promise<{ text: string; model: string }>;
  };
  ui: {
    register(contribution: {
      id: string;
      point: NovaUIExtensionPoint;
      title: string;
      description?: string;
      commandId?: string;
      icon?: string;
      blocks?: NovaUIBlock[];
    }): Promise<unknown>;
  };
  vm?: {
    // Read-only inspection
    listMachines(): Promise<NovaVmMachineInfo[]>;
    getMachine(id: string): Promise<NovaVmMachineInfo | null>;
    getRegisters(machineId: string): Promise<NovaVmRegisterInfo[]>;
    readMemory(machineId: string, address: number, length: number): Promise<number[]>;
    listDisk(machineId: string): Promise<NovaVmDiskFile[]>;
    listSnapshots(machineId: string): Promise<NovaVmSnapshotInfo[]>;
    // Lifecycle operations (require explicit permission)
    createMachine(config: { name: string; ramKB: number; diskKB: number }): Promise<NovaVmMachineInfo>;
    deleteMachine(id: string): Promise<{ ok: boolean }>;
    powerOn(id: string): Promise<{ ok: boolean }>;
    powerOff(id: string): Promise<{ ok: boolean }>;
    reset(id: string): Promise<{ ok: boolean }>;
    pause(id: string): Promise<{ ok: boolean }>;
    resume(id: string): Promise<{ ok: boolean }>;
    createSnapshot(machineId: string, name: string): Promise<NovaVmSnapshotInfo>;
    deleteSnapshot(snapshotId: string): Promise<{ ok: boolean }>;
    restoreSnapshot(snapshotId: string): Promise<{ ok: boolean; error?: string }>;
  };
  registerCommand(
    id: string,
    handler: (payload: Record<string, unknown>) => unknown | Promise<unknown>
  ): void;
  onEvent(
    event: NovaEventName,
    handler: (envelope: NovaEventEnvelope) => void | Promise<void>
  ): Promise<void>;
}

export interface NovaPluginDefinition {
  manifest: NovaPluginManifestV2;
  activate(ctx: NovaPluginContext): void | Promise<void>;
  deactivate?(): void | Promise<void>;
}

export class NovaSdkError extends Error {
  public readonly code: string;
  public readonly details?: Record<string, unknown>;

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "NovaSdkError";
    this.code = code;
    this.details = details;
  }
}
