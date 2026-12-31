import { createContext, useContext } from "react";
import { createDefaultAIProviderRegistry } from "../core/ai/builtinDescriptors";
import { PluginService } from "../core/plugins/pluginService";
import type { InstalledPlugin, PluginManifest, PluginPermission } from "../core/plugins/contracts";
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

export type AppView = "dashboard" | "workspace" | "settings" | "plugins";

export interface AppServices {
  storage: NovaStorageAdapter;
  projectService: ProjectService;
  settingsService: SettingsService;
  aiRegistry: AIProviderRegistry;
  deploymentRegistry: DeploymentConnectorRegistry;
  plugins: InstalledPlugin[];
  gatewayClient: GatewayAIClient;
  runtimeClient: RuntimeClient;
  gitClient: GitClient;
  verificationClient: VerificationClient;
  generationOrchestrator: GenerationOrchestrator;
  pluginService: PluginService;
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
  return {
    storage: resolvedStorage,
    projectService: new ProjectService(resolvedStorage),
    settingsService: new SettingsService(resolvedStorage),
    aiRegistry: createDefaultAIProviderRegistry(),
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
  };
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error("useApp must be used within an AppProvider.");
  }
  return ctx;
}
