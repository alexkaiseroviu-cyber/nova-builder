import { createContext, useContext } from "react";
import { createDefaultAIProviderRegistry } from "../core/ai/builtinDescriptors";
import { PluginService } from "../core/plugins/pluginService";
import type { InstalledPlugin, PluginManifest, PluginPermission } from "../core/plugins/contracts";
import { PluginRuntime } from "../core/plugins/runtime/pluginRuntime";
import { PluginPackageManager } from "../core/plugins/packaging/packageManager";
import { LocalCatalogProvider } from "../core/plugins/marketplace/localCatalogProvider";
import { MarketplaceService } from "../core/plugins/marketplace/marketplaceService";
import { lab as omniLab } from "@nova/omniemu";
import type { AIProviderCapabilityReport } from "../core/ai/contracts";
import { GatewayAIClient, type GatewayHealth } from "../core/ai/gatewayClient";
import type { AIProviderRegistry } from "../core/ai/registry";
import { createDefaultDeploymentConnectorRegistry } from "../core/deployment/builtinDescriptors";
import type { DeploymentConnectorRegistry } from "../core/deployment/registry";
import type { GenerationRecord, GenerationRequest } from "../core/generation/models";
import {
  type GeneratePlanCallbacks,
  GenerationOrchestrator,
} from "../core/generation/orchestrator";
import type { CreateProjectInput, Project } from "../core/projects/models";
import type { ProjectRuntimePreferences } from "../core/runtime/contracts";
import { RuntimeClient } from "../core/runtime/runtimeClient";
import { GitClient } from "../core/git/gitClient";
import { VerificationClient } from "../core/debugging/verificationClient";
import { ProjectService } from "../core/projects/projectService";
import type { AppSettings } from "../core/settings/models";
import { SettingsService } from "../core/settings/settingsService";
import { createDefaultStorage } from "../core/storage/createStorage";
import type { NovaStorageAdapter, StorageBackendInfo } from "../core/storage/storageAdapter";

export type AppView = "dashboard" | "workspace" | "settings" | "plugins" | "omniemu";

export interface AppServices {
  storage: NovaStorageAdapter;
  projectService: ProjectService;
  settingsService: SettingsService;
  aiRegistry: AIProviderRegistry;
  deploymentRegistry: DeploymentConnectorRegistry;
  gatewayClient: GatewayAIClient;
  runtimeClient: RuntimeClient;
  gitClient: GitClient;
  verificationClient: VerificationClient;
  generationOrchestrator: GenerationOrchestrator;
  pluginService: PluginService;
  pluginRuntime: PluginRuntime;
  pluginPackageManager: PluginPackageManager;
  localCatalogProvider: LocalCatalogProvider;
  marketplaceService: MarketplaceService;
}

export interface AppContextValue {
  view: AppView;
  setView: (view: AppView) => void;
  projects: Project[];
  activeProject: Project | null;
  settings: AppSettings;
  backendInfo: StorageBackendInfo;
  aiRegistry: AIProviderRegistry;
  deploymentRegistry: DeploymentConnectorRegistry;
  plugins: InstalledPlugin[];
  pluginRuntime: PluginRuntime;
  pluginPackageManager: PluginPackageManager;
  localCatalogProvider: LocalCatalogProvider;
  marketplaceService: MarketplaceService;
  gatewayClient: GatewayAIClient;
  runtimeClient: RuntimeClient;
  gitClient: GitClient;
  verificationClient: VerificationClient;
  gatewayHealth: GatewayHealth;
  providerReports: AIProviderCapabilityReport[];
  refreshGatewayStatus: () => Promise<void>;
  isLoading: boolean;
  error: string | null;
  clearError: () => void;
  refreshProjects: () => Promise<void>;
  openProject: (projectId: string) => Promise<void>;
  createProject: (input: CreateProjectInput) => Promise<Project>;
  importProjectFromFiles: (input: {
    id?: string;
    name: string;
    description?: string;
    framework: string;
    templateId?: Project["metadata"]["templateId"];
    tags?: string[];
    files: readonly { path: string; content: string }[];
  }) => Promise<Project>;
  replaceProjectFiles: (
    projectId: string,
    files: readonly { path: string; content: string }[]
  ) => Promise<Project>;
  renameProject: (projectId: string, name: string) => Promise<Project>;
  deleteProject: (projectId: string) => Promise<void>;
  createFile: (projectId: string, path: string, content?: string) => Promise<Project>;
  updateFile: (projectId: string, path: string, content: string) => Promise<Project>;
  renameFile: (projectId: string, oldPath: string, newPath: string) => Promise<Project>;
  duplicateFile: (
    projectId: string,
    sourcePath: string,
    targetPath?: string
  ) => Promise<{ project: Project; duplicatedPath: string }>;
  deleteFile: (projectId: string, path: string) => Promise<Project>;
  deleteFolder: (
    projectId: string,
    folderPath: string
  ) => Promise<{ project: Project; deletedPaths: string[] }>;
  updateRuntimePreferences: (
    projectId: string,
    partial: Partial<ProjectRuntimePreferences>
  ) => Promise<Project>;
  exportProjectJSON: (projectId: string) => Promise<string>;
  saveSettings: (partial: Partial<Omit<AppSettings, "updatedAt">>) => Promise<AppSettings>;
  resetSettings: () => Promise<AppSettings>;
  listGenerationHistory: (projectId: string) => Promise<GenerationRecord[]>;
  generatePlan: (
    request: GenerationRequest,
    callbacks?: GeneratePlanCallbacks,
    signal?: AbortSignal
  ) => Promise<GenerationRecord>;
  applyGeneration: (recordId: string) => Promise<{ project: Project; record: GenerationRecord }>;
  rollbackGeneration: (recordId: string) => Promise<{ project: Project; record: GenerationRecord }>;
  refreshPlugins: () => Promise<InstalledPlugin[]>;
  installPlugin: (
    manifest: PluginManifest,
    permissions: readonly PluginPermission[]
  ) => Promise<InstalledPlugin>;
  setPluginEnabled: (pluginId: string, enabled: boolean) => Promise<InstalledPlugin>;
  uninstallPlugin: (pluginId: string) => Promise<void>;
  updatePluginPermissions: (
    pluginId: string,
    permissions: readonly PluginPermission[]
  ) => Promise<InstalledPlugin>;
  installPluginPackage: (
    rawPackage: unknown,
    permissions: readonly PluginPermission[]
  ) => Promise<InstalledPlugin>;
  upgradePluginPackage: (
    rawPackage: unknown,
    permissions: readonly PluginPermission[]
  ) => Promise<InstalledPlugin>;
  rollbackPlugin: (pluginId: string, backupId?: string) => Promise<InstalledPlugin>;
}

export const AppContext = createContext<AppContextValue | null>(null);

export function createAppServices(
  storage?: NovaStorageAdapter,
  gatewayClient?: GatewayAIClient,
  runtimeClient?: RuntimeClient,
  gitClient?: GitClient,
  verificationClient?: VerificationClient,
  pluginService?: PluginService
): AppServices {
  const resolvedStorage = storage ?? createDefaultStorage();
  const resolvedGateway = gatewayClient ?? new GatewayAIClient();
  const resolvedRuntime = runtimeClient ?? new RuntimeClient();
  const resolvedGit = gitClient ?? new GitClient();
  const resolvedVerification = verificationClient ?? new VerificationClient();
  const resolvedPlugins = pluginService ?? new PluginService(resolvedStorage);
  const resolvedProjectService = new ProjectService(resolvedStorage);
  const resolvedAiRegistry = createDefaultAIProviderRegistry();
  const resolvedPackageManager = new PluginPackageManager(resolvedPlugins);
  const resolvedLocalCatalog = new LocalCatalogProvider();
  const resolvedMarketplace = new MarketplaceService(resolvedPackageManager, [
    resolvedLocalCatalog,
  ]);
  const resolvedPluginRuntime = new PluginRuntime({
    storage: resolvedStorage,
    pluginService: resolvedPlugins,
    workspace: {
      getActiveProjectMetadata: async () => {
        const projects = await resolvedProjectService.listProjects();
        const first = projects[0];
        if (!first) return null;
        return {
          projectId: first.id,
          name: first.name,
          template: first.metadata.framework,
          filePaths: first.files.map((f) => f.path),
        };
      },
      createProjectFile: async (projectId, path, content) => {
        await resolvedProjectService.createFile(projectId, path, content);
        return { created: true, path };
      },
      modifyProjectFile: async (projectId, path, content) => {
        await resolvedProjectService.updateFile(projectId, path, content);
        return { modified: true, path };
      },
    },
    ai: {
      listPermittedModels: async () =>
        resolvedAiRegistry.list().map((d) => ({
          providerId: d.id,
          providerLabel: d.name,
          model: d.defaultModels[0] ?? "",
        })),
      requestGeneration: async () => {
        throw new Error("Configure an AI provider in Settings to run plugin AI generation.");
      },
    },
    vm: {
      listMachines: async () => omniLab.listMachines(),
      getMachine: async (id) => omniLab.getMachine(id),
      getRegisters: async (machineId) => omniLab.getRegisters(machineId),
      readMemory: async (machineId, address, length) => omniLab.readMemory(machineId, address, length),
      listDisk: async (machineId) => omniLab.listDiskFiles(machineId),
      listSnapshots: async (machineId) => omniLab.listSnapshots(machineId),
      createMachine: async (config) => {
        const profile = {
          id: crypto.randomUUID(),
          name: config.name,
          backend: "lattice" as const,
          arch: "rv32" as const,
          cpus: 1 as const,
          ramKB: config.ramKB as 128 | 256 | 512 | 1024,
          diskKB: config.diskKB as 64 | 128 | 256,
          width: 320 as const,
          height: 200 as const,
          dpi: 160,
          createdAt: Date.now(),
        };
        omniLab.create(profile);
        const machines = omniLab.listMachines();
        const created = machines[machines.length - 1];
        if (!created) throw new Error("Failed to create machine");
        return created;
      },
      deleteMachine: async (id) => omniLab.deleteMachine(id),
      powerOn: async (id) => omniLab.setPower(id, true),
      powerOff: async (id) => omniLab.setPower(id, false),
      reset: async (id) => omniLab.resetMachine(id),
      pause: async (id) => omniLab.pauseMachine(id),
      resume: async (id) => omniLab.resumeMachine(id),
      createSnapshot: async (machineId, name) => {
        const snap = omniLab.createSnapshotFor(machineId, name);
        if (!snap) throw new Error("Failed to create snapshot");
        return snap;
      },
      deleteSnapshot: async (snapshotId) => omniLab.deleteSnapshotById(snapshotId),
      restoreSnapshot: async (snapshotId) => omniLab.restoreSnapshotById(snapshotId),
    },
  });
  return {
    storage: resolvedStorage,
    projectService: resolvedProjectService,
    settingsService: new SettingsService(resolvedStorage),
    aiRegistry: resolvedAiRegistry,
    deploymentRegistry: createDefaultDeploymentConnectorRegistry(),
    gatewayClient: resolvedGateway,
    runtimeClient: resolvedRuntime,
    gitClient: resolvedGit,
    verificationClient: resolvedVerification,
    generationOrchestrator: new GenerationOrchestrator(
      resolvedStorage,
      resolvedGateway
    ),
    pluginService: resolvedPlugins,
    pluginRuntime: resolvedPluginRuntime,
    pluginPackageManager: resolvedPackageManager,
    localCatalogProvider: resolvedLocalCatalog,
    marketplaceService: resolvedMarketplace,
  };
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error("useApp must be used within an AppProvider.");
  }
  return ctx;
}
