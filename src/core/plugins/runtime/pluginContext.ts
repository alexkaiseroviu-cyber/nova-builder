import type { NovaStorageAdapter } from "../../storage/storageAdapter";
import type { CapabilityEnforcer } from "../capabilities";
import { validateSafeWorkspacePath } from "../capabilities";
import type { PluginEventName, PluginUIExtensionPoint } from "../contracts";
import { redactSensitiveText, redactSensitiveValue } from "../redaction";
import type { PluginUIExtensionRegistry } from "../uiExtensions";
import type { PluginEventBus } from "./pluginEventBus";
import type { PluginResourceManager } from "./pluginResourceManager";
import {
  PluginCapabilityDeniedError,
  PluginResourceLimitError,
} from "./pluginRuntimeErrors";

export type PluginLogLevel = "debug" | "info" | "warn" | "error";

export interface PluginLogEntry {
  id: string;
  pluginId: string;
  level: PluginLogLevel;
  message: string;
  data?: unknown;
  timestamp: string;
}

export interface WorkspaceMetadataSnapshot {
  projectId: string;
  name: string;
  template: string;
  filePaths: string[];
}

export interface ModelMetadataSnapshot {
  providerId: string;
  providerLabel: string;
  model: string;
}

export interface HostWorkspaceBridge {
  getActiveProjectMetadata: () => Promise<WorkspaceMetadataSnapshot | null>;
  createProjectFile: (
    projectId: string,
    path: string,
    content: string
  ) => Promise<{ created: boolean; path: string }>;
  modifyProjectFile: (
    projectId: string,
    path: string,
    content: string
  ) => Promise<{ modified: boolean; path: string }>;
}

export interface HostAiBridge {
  listPermittedModels: () => Promise<ModelMetadataSnapshot[]>;
  requestGeneration: (prompt: string) => Promise<{ text: string; model: string }>;
}

export interface HostNetworkBridge {
  fetchHttps: (
    url: string,
    options?: { method?: "GET" | "POST"; headers?: Record<string, string>; body?: string }
  ) => Promise<{ status: number; body: string }>;
}

export interface VmMachineInfo {
  id: string;
  name: string;
  status: "stopped" | "running" | "paused" | "halted" | "fault";
  ramKB: number;
  diskKB: number;
  width: number;
  height: number;
  pc: number;
  cycles: number;
  halted: boolean;
  trap: string | null;
}

export interface VmRegisterInfo {
  index: number;
  name: string;
  value: number;
}

export interface VmSnapshotInfo {
  id: string;
  machineId: string;
  name: string;
  timestamp: number;
}

export interface VmDiskFile {
  name: string;
  size: number;
}

export interface HostVmBridge {
  listMachines: () => Promise<VmMachineInfo[]>;
  getMachine: (id: string) => Promise<VmMachineInfo | null>;
  getRegisters: (machineId: string) => Promise<VmRegisterInfo[]>;
  readMemory: (machineId: string, address: number, length: number) => Promise<number[]>;
  listDisk: (machineId: string) => Promise<VmDiskFile[]>;
  listSnapshots: (machineId: string) => Promise<VmSnapshotInfo[]>;
  createMachine: (config: { name: string; ramKB: number; diskKB: number }) => Promise<VmMachineInfo>;
  deleteMachine: (id: string) => Promise<{ ok: boolean }>;
  powerOn: (id: string) => Promise<{ ok: boolean }>;
  powerOff: (id: string) => Promise<{ ok: boolean }>;
  reset: (id: string) => Promise<{ ok: boolean }>;
  pause: (id: string) => Promise<{ ok: boolean }>;
  resume: (id: string) => Promise<{ ok: boolean }>;
  createSnapshot: (machineId: string, name: string) => Promise<VmSnapshotInfo>;
  deleteSnapshot: (snapshotId: string) => Promise<{ ok: boolean }>;
  restoreSnapshot: (snapshotId: string) => Promise<{ ok: boolean; error?: string }>;
}

export interface PluginHostServices {
  storage: NovaStorageAdapter;
  enforcer: CapabilityEnforcer;
  eventBus: PluginEventBus;
  resourceManager: PluginResourceManager;
  uiRegistry: PluginUIExtensionRegistry;
  workspace?: HostWorkspaceBridge;
  ai?: HostAiBridge;
  network?: HostNetworkBridge;
  vm?: HostVmBridge;
  onLog: (entry: PluginLogEntry) => void;
}

const FORBIDDEN_REQUEST_HEADERS = new Set([
  "authorization",
  "cookie",
  "x-api-key",
  "proxy-authorization",
]);

/**
 * Host-side capability-enforcing dispatcher for a single plugin's RPC calls.
 * Strictly scopes all workspace calls to the active projectId and all storage
 * calls to the calling pluginId.
 */
export class PluginHostContext {
  private logSeq = 0;

  constructor(
    public readonly pluginId: string,
    private readonly services: PluginHostServices,
    private readonly activeProjectId?: string
  ) {}

  private assertCapability(
    capability: Parameters<CapabilityEnforcer["check"]>[1],
    policyContext?: Parameters<CapabilityEnforcer["check"]>[2]
  ): void {
    const check = this.services.enforcer.check(
      this.pluginId,
      capability,
      policyContext
    );
    if (!check.allowed) {
      throw new PluginCapabilityDeniedError(
        this.pluginId,
        capability,
        check.reason ?? `Capability "${capability}" denied.`
      );
    }
  }

  public async handleRpc(method: string, rawArgs: unknown): Promise<unknown> {
    const args =
      rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
        ? (rawArgs as Record<string, unknown>)
        : {};

    switch (method) {
      case "log": {
        const levelRaw = args.level;
        const level: PluginLogLevel =
          levelRaw === "debug" ||
          levelRaw === "info" ||
          levelRaw === "warn" ||
          levelRaw === "error"
            ? levelRaw
            : "info";
        const message = redactSensitiveText(String(args.message ?? "")).slice(0, 2000);
        const data =
          args.data !== undefined ? redactSensitiveValue(args.data) : undefined;
        this.services.onLog({
          id: `log-${this.pluginId}-${++this.logSeq}`,
          pluginId: this.pluginId,
          level,
          message,
          ...(data !== undefined ? { data } : {}),
          timestamp: new Date().toISOString(),
        });
        return { ok: true };
      }

      case "workspace.metadata.read": {
        this.assertCapability("workspace.metadata.read");
        if (!this.services.workspace) return null;
        const meta = await this.services.workspace.getActiveProjectMetadata();
        if (!meta) return null;
        // Cross-project isolation: if bound to a specific projectId, never return another project's data
        if (this.activeProjectId && meta.projectId !== this.activeProjectId) {
          return null;
        }
        // Filter out restricted paths (e.g. .env*)
        return {
          projectId: meta.projectId,
          name: meta.name,
          template: meta.template,
          filePaths: meta.filePaths.filter((p) => validateSafeWorkspacePath(p).allowed),
        };
      }

      case "workspace.files.create": {
        const path = String(args.path ?? "");
        const content = String(args.content ?? "");
        const targetProjectId =
          typeof args.projectId === "string" ? args.projectId : undefined;
        if (
          targetProjectId &&
          this.activeProjectId &&
          targetProjectId !== this.activeProjectId
        ) {
          throw new PluginCapabilityDeniedError(
            this.pluginId,
            "workspace.files.create",
            "Cross-project file access is strictly prohibited."
          );
        }
        this.assertCapability("workspace.files.create", { path });
        if (content.length > 128 * 1024) {
          throw new PluginResourceLimitError(
            this.pluginId,
            "File content exceeds the 128 KB plugin write limit."
          );
        }
        if (!this.services.workspace) {
          throw new Error("No active workspace bridge available.");
        }
        const meta = await this.services.workspace.getActiveProjectMetadata();
        const projectId = this.activeProjectId ?? meta?.projectId;
        if (!projectId) {
          throw new Error("No active project is open.");
        }
        return this.services.workspace.createProjectFile(projectId, path, content);
      }

      case "workspace.files.modify": {
        const path = String(args.path ?? "");
        const content = String(args.content ?? "");
        const targetProjectId =
          typeof args.projectId === "string" ? args.projectId : undefined;
        if (
          targetProjectId &&
          this.activeProjectId &&
          targetProjectId !== this.activeProjectId
        ) {
          throw new PluginCapabilityDeniedError(
            this.pluginId,
            "workspace.files.modify",
            "Cross-project file modification is strictly prohibited."
          );
        }
        this.assertCapability("workspace.files.modify", { path });
        if (content.length > 128 * 1024) {
          throw new PluginResourceLimitError(
            this.pluginId,
            "File content exceeds the 128 KB plugin write limit."
          );
        }
        if (!this.services.workspace) {
          throw new Error("No active workspace bridge available.");
        }
        const meta = await this.services.workspace.getActiveProjectMetadata();
        const projectId = this.activeProjectId ?? meta?.projectId;
        if (!projectId) {
          throw new Error("No active project is open.");
        }
        return this.services.workspace.modifyProjectFile(projectId, path, content);
      }

      case "storage.get": {
        this.assertCapability("storage.plugin.rw");
        const key = String(args.key ?? "");
        if (!key || key.length > 128) {
          throw new Error("Storage key must be 1-128 characters.");
        }
        // Strictly scoped to this.pluginId; ignores any caller-supplied pluginId
        return this.services.storage.getPluginStorageValue(this.pluginId, key);
      }

      case "storage.set": {
        const key = String(args.key ?? "");
        const value = String(args.value ?? "");
        if (!key || key.length > 128) {
          throw new Error("Storage key must be 1-128 characters.");
        }
        const bytes = new TextEncoder().encode(value).byteLength;
        this.assertCapability("storage.plugin.rw", { bytes });
        if (bytes > this.services.resourceManager.limits.maxStorageEntryBytes) {
          throw new PluginResourceLimitError(
            this.pluginId,
            `Storage value exceeds ${this.services.resourceManager.limits.maxStorageEntryBytes} bytes.`
          );
        }
        const existingKeys = await this.services.storage.listPluginStorageKeys(
          this.pluginId
        );
        if (
          !existingKeys.includes(key) &&
          existingKeys.length >= this.services.resourceManager.limits.maxStorageKeysPerPlugin
        ) {
          throw new PluginResourceLimitError(
            this.pluginId,
            `Plugin reached maximum of ${this.services.resourceManager.limits.maxStorageKeysPerPlugin} storage keys.`
          );
        }
        await this.services.storage.setPluginStorageValue(this.pluginId, key, value);
        return { ok: true };
      }

      case "storage.delete": {
        this.assertCapability("storage.plugin.rw");
        const key = String(args.key ?? "");
        await this.services.storage.deletePluginStorageValue(this.pluginId, key);
        return { ok: true };
      }

      case "storage.listKeys": {
        this.assertCapability("storage.plugin.rw");
        return this.services.storage.listPluginStorageKeys(this.pluginId);
      }

      case "network.https.fetch": {
        const url = String(args.url ?? "");
        this.assertCapability("network.https.fetch", { url });
        const methodOpt = args.method === "POST" ? "POST" : "GET";
        const sanitizedHeaders: Record<string, string> = {};
        if (args.headers && typeof args.headers === "object" && !Array.isArray(args.headers)) {
          for (const [k, v] of Object.entries(args.headers as Record<string, unknown>)) {
            if (!FORBIDDEN_REQUEST_HEADERS.has(k.toLowerCase())) {
              sanitizedHeaders[k] = String(v);
            }
          }
        }
        const body = typeof args.body === "string" ? args.body.slice(0, 64 * 1024) : undefined;
        if (this.services.network) {
          const res = await this.services.network.fetchHttps(url, {
            method: methodOpt,
            headers: sanitizedHeaders,
            ...(body !== undefined ? { body } : {}),
          });
          return {
            status: res.status,
            body: res.body.slice(
              0,
              this.services.resourceManager.limits.maxNetworkResponseBytes
            ),
          };
        }
        const response = await fetch(url, {
          method: methodOpt,
          headers: sanitizedHeaders,
          ...(body !== undefined ? { body } : {}),
          credentials: "omit",
        });
        const text = await response.text();
        return {
          status: response.status,
          body: text.slice(
            0,
            this.services.resourceManager.limits.maxNetworkResponseBytes
          ),
        };
      }

      case "ai.models.read": {
        this.assertCapability("ai.models.read");
        if (!this.services.ai) return [];
        const models = await this.services.ai.listPermittedModels();
        // Return only non-sensitive metadata
        return models.map((m) => ({
          providerId: m.providerId,
          providerLabel: m.providerLabel,
          model: m.model,
        }));
      }

      case "ai.generation.request": {
        this.assertCapability("ai.generation.request");
        const prompt = String(args.prompt ?? "").trim();
        if (!prompt || prompt.length > 8000) {
          throw new Error("AI prompt must be between 1 and 8000 characters.");
        }
        if (!this.services.ai) {
          throw new Error("AI host bridge is not configured.");
        }
        return this.services.ai.requestGeneration(prompt);
      }

      case "ui.register": {
        return this.services.uiRegistry.register(this.pluginId, {
          id: String(args.id ?? ""),
          point: args.point as PluginUIExtensionPoint,
          title: String(args.title ?? ""),
          ...(typeof args.description === "string"
            ? { description: args.description }
            : {}),
          ...(typeof args.commandId === "string" ? { commandId: args.commandId } : {}),
          ...(typeof args.icon === "string" ? { icon: args.icon } : {}),
          ...(args.blocks !== undefined ? { blocks: args.blocks } : {}),
        });
      }

      case "events.subscribe": {
        const event = String(args.event ?? "") as PluginEventName;
        this.assertCapability("events.subscribe", { event });
        return { subscribed: true, event };
      }

      // ===== VM capabilities =====
      case "vm.machines.read": {
        this.assertCapability("vm.machines.read");
        if (!this.services.vm) return [];
        return this.services.vm.listMachines();
      }

      case "vm.machine.read": {
        this.assertCapability("vm.machine.read");
        if (!this.services.vm) return null;
        return this.services.vm.getMachine(String(args.id ?? ""));
      }

      case "vm.registers.read": {
        this.assertCapability("vm.registers.read");
        if (!this.services.vm) return [];
        return this.services.vm.getRegisters(String(args.machineId ?? ""));
      }

      case "vm.memory.read": {
        this.assertCapability("vm.memory.read");
        if (!this.services.vm) return [];
        const address = Number(args.address ?? 0);
        const length = Math.min(Number(args.length ?? 0), 4096);
        return this.services.vm.readMemory(String(args.machineId ?? ""), address, length);
      }

      case "vm.disk.read": {
        this.assertCapability("vm.disk.read");
        if (!this.services.vm) return [];
        return this.services.vm.listDisk(String(args.machineId ?? ""));
      }

      case "vm.snapshots.read": {
        this.assertCapability("vm.snapshots.read");
        if (!this.services.vm) return [];
        return this.services.vm.listSnapshots(String(args.machineId ?? ""));
      }

      case "vm.machine.create": {
        this.assertCapability("vm.machine.create");
        if (!this.services.vm) throw new Error("VM bridge not available.");
        return this.services.vm.createMachine({
          name: String(args.name ?? "Plugin Machine"),
          ramKB: Number(args.ramKB ?? 256),
          diskKB: Number(args.diskKB ?? 64),
        });
      }

      case "vm.machine.delete": {
        this.assertCapability("vm.machine.delete");
        if (!this.services.vm) return { ok: false };
        return this.services.vm.deleteMachine(String(args.id ?? ""));
      }

      case "vm.machine.power": {
        this.assertCapability("vm.machine.power");
        if (!this.services.vm) return { ok: false };
        const on = Boolean(args.on);
        return on
          ? this.services.vm.powerOn(String(args.id ?? ""))
          : this.services.vm.powerOff(String(args.id ?? ""));
      }

      case "vm.machine.reset": {
        this.assertCapability("vm.machine.reset");
        if (!this.services.vm) return { ok: false };
        return this.services.vm.reset(String(args.id ?? ""));
      }

      case "vm.machine.pause": {
        this.assertCapability("vm.machine.pause");
        if (!this.services.vm) return { ok: false };
        return this.services.vm.pause(String(args.id ?? ""));
      }

      case "vm.machine.resume": {
        this.assertCapability("vm.machine.pause");
        if (!this.services.vm) return { ok: false };
        return this.services.vm.resume(String(args.id ?? ""));
      }

      case "vm.snapshots.create": {
        this.assertCapability("vm.snapshots.create");
        if (!this.services.vm) throw new Error("VM bridge not available.");
        return this.services.vm.createSnapshot(
          String(args.machineId ?? ""),
          String(args.name ?? "")
        );
      }

      case "vm.snapshots.delete": {
        this.assertCapability("vm.snapshots.delete");
        if (!this.services.vm) return { ok: false };
        return this.services.vm.deleteSnapshot(String(args.id ?? ""));
      }

      case "vm.snapshots.restore": {
        this.assertCapability("vm.snapshots.restore");
        if (!this.services.vm) return { ok: false, error: "VM bridge not available" };
        return this.services.vm.restoreSnapshot(String(args.id ?? ""));
      }

      default:
        throw new PluginCapabilityDeniedError(
          this.pluginId,
          "editor.commands.register",
          `Unknown or unauthorized host RPC method: "${method}".`
        );
    }
  }
}
