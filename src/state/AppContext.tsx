import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { AIProviderCapabilityReport } from "../core/ai/contracts";
import type { InstalledPlugin, PluginManifest, PluginPermission } from "../core/plugins/contracts";
import type { GatewayHealth } from "../core/ai/gatewayClient";
import type { GenerationRecord, GenerationRequest } from "../core/generation/models";
import type { GeneratePlanCallbacks } from "../core/generation/orchestrator";
import type { CreateProjectInput, Project } from "../core/projects/models";
import type { ProjectRuntimePreferences } from "../core/runtime/contracts";
import { type AppSettings, DEFAULT_APP_SETTINGS } from "../core/settings/models";
import {
  AppContext,
  type AppContextValue,
  type AppServices,
  type AppView,
  createAppServices,
} from "./appServices";

interface AppProviderProps {
  children: ReactNode;
  services?: AppServices;
}

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return "An unexpected error occurred.";
}

export function AppProvider({ children, services }: AppProviderProps) {
  const resolvedServices = useMemo(
    () => services ?? createAppServices(),
    [services]
  );

  const [view, setView] = useState<AppView>("dashboard");
  const [projects, setProjects] = useState<Project[]>([]);
  const [plugins, setPlugins] = useState<InstalledPlugin[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [gatewayHealth, setGatewayHealth] = useState<GatewayHealth>({
    online: false,
    message: "Checking local AI gateway...",
  });
  const [providerReports, setProviderReports] = useState<
    AIProviderCapabilityReport[]
  >(() => resolvedServices.aiRegistry.discoverCapabilities());
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) ?? null,
    [projects, activeProjectId]
  );

  const refreshGatewayStatus = useCallback(async () => {
    const health = await resolvedServices.gatewayClient.checkHealth();
    setGatewayHealth(health);
    if (health.online) {
      try {
        const live = await resolvedServices.gatewayClient.listProviders();
        setProviderReports(live);
        return;
      } catch {
        // Fallback to local descriptors below
      }
    }
    setProviderReports(resolvedServices.aiRegistry.discoverCapabilities());
  }, [resolvedServices]);

  const refreshProjects = useCallback(async () => {
    setError(null);
    try {
      const list = await resolvedServices.projectService.listProjects();
      setProjects(list);
    } catch (err) {
      setError(getErrorMessage(err));
    }
  }, [resolvedServices]);

  useEffect(() => {
    let cancelled = false;
    async function bootstrap() {
      setIsLoading(true);
      setError(null);
      try {
        const [loadedProjects, loadedSettings, loadedPlugins] = await Promise.all([
          resolvedServices.projectService.listProjects(),
          resolvedServices.settingsService.loadSettings(),
          resolvedServices.pluginService.listInstalled(),
        ]);
        if (!cancelled) {
          setProjects(loadedProjects);
          setSettings(loadedSettings);
          setPlugins(loadedPlugins);
          void resolvedServices.pluginRuntime.initialize();
        }
      } catch (err) {
        if (!cancelled) {
          setError(getErrorMessage(err));
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
      if (!cancelled) {
        await refreshGatewayStatus();
      }
    }
    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, [resolvedServices, refreshGatewayStatus]);

  const syncUpdatedProject = useCallback((updated: Project) => {
    setProjects((prev) => {
      const exists = prev.some((p) => p.id === updated.id);
      const next = exists
        ? prev.map((p) => (p.id === updated.id ? updated : p))
        : [updated, ...prev];
      return [...next].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    });
  }, []);

  const openProject = useCallback(
    async (projectId: string) => {
      setError(null);
      try {
        const loaded = await resolvedServices.projectService.getProject(projectId);
        if (!loaded) {
          setError(`Project "${projectId}" could not be found.`);
          return;
        }
        syncUpdatedProject(loaded);
        setActiveProjectId(loaded.id);
        setView("workspace");
      } catch (err) {
        setError(getErrorMessage(err));
      }
    },
    [resolvedServices, syncUpdatedProject]
  );

  const createProject = useCallback(
    async (input: CreateProjectInput): Promise<Project> => {
      setError(null);
      const created = await resolvedServices.projectService.createProject(input);
      syncUpdatedProject(created);
      return created;
    },
    [resolvedServices, syncUpdatedProject]
  );

  const renameProject = useCallback(
    async (projectId: string, name: string): Promise<Project> => {
      setError(null);
      const updated = await resolvedServices.projectService.renameProject(
        projectId,
        name
      );
      syncUpdatedProject(updated);
      return updated;
    },
    [resolvedServices, syncUpdatedProject]
  );

  const deleteProject = useCallback(
    async (projectId: string): Promise<void> => {
      setError(null);
      await resolvedServices.runtimeClient.cleanupProject(projectId);
      await resolvedServices.projectService.deleteProject(projectId);
      setProjects((prev) => prev.filter((p) => p.id !== projectId));
      setActiveProjectId((current) => {
        if (current === projectId) {
          setView("dashboard");
          return null;
        }
        return current;
      });
    },
    [resolvedServices]
  );

  const createFile = useCallback(
    async (projectId: string, path: string, content = ""): Promise<Project> => {
      setError(null);
      const updated = await resolvedServices.projectService.createFile(
        projectId,
        path,
        content
      );
      syncUpdatedProject(updated);
      return updated;
    },
    [resolvedServices, syncUpdatedProject]
  );

  const updateFile = useCallback(
    async (projectId: string, path: string, content: string): Promise<Project> => {
      setError(null);
      const updated = await resolvedServices.projectService.updateFile(
        projectId,
        path,
        content
      );
      syncUpdatedProject(updated);
      return updated;
    },
    [resolvedServices, syncUpdatedProject]
  );

  const renameFile = useCallback(
    async (projectId: string, oldPath: string, newPath: string): Promise<Project> => {
      setError(null);
      const updated = await resolvedServices.projectService.renameFile(
        projectId,
        oldPath,
        newPath
      );
      syncUpdatedProject(updated);
      return updated;
    },
    [resolvedServices, syncUpdatedProject]
  );

  const duplicateFile = useCallback(
    async (
      projectId: string,
      sourcePath: string,
      targetPath?: string
    ): Promise<{ project: Project; duplicatedPath: string }> => {
      setError(null);
      const result = await resolvedServices.projectService.duplicateFile(
        projectId,
        sourcePath,
        targetPath
      );
      syncUpdatedProject(result.project);
      return result;
    },
    [resolvedServices, syncUpdatedProject]
  );

  const deleteFolder = useCallback(
    async (
      projectId: string,
      folderPath: string
    ): Promise<{ project: Project; deletedPaths: string[] }> => {
      setError(null);
      const result = await resolvedServices.projectService.deleteFolder(
        projectId,
        folderPath
      );
      syncUpdatedProject(result.project);
      return result;
    },
    [resolvedServices, syncUpdatedProject]
  );

  const deleteFile = useCallback(
    async (projectId: string, path: string): Promise<Project> => {
      setError(null);
      const updated = await resolvedServices.projectService.deleteFile(
        projectId,
        path
      );
      syncUpdatedProject(updated);
      return updated;
    },
    [resolvedServices, syncUpdatedProject]
  );

  const importProjectFromFiles = useCallback(
    async (input: {
      id?: string;
      name: string;
      description?: string;
      framework: string;
      templateId?: Project["metadata"]["templateId"];
      tags?: string[];
      files: readonly { path: string; content: string }[];
    }): Promise<Project> => {
      setError(null);
      const created =
        await resolvedServices.projectService.createProjectFromImportedFiles(
          input
        );
      setProjects((prev) => [created, ...prev.filter((p) => p.id !== created.id)]);
      return created;
    },
    [resolvedServices]
  );

  const replaceProjectFiles = useCallback(
    async (
      projectId: string,
      files: readonly { path: string; content: string }[]
    ): Promise<Project> => {
      setError(null);
      const updated =
        await resolvedServices.projectService.replaceProjectFiles(
          projectId,
          files
        );
      syncUpdatedProject(updated);
      return updated;
    },
    [resolvedServices, syncUpdatedProject]
  );

  const updateRuntimePreferences = useCallback(
    async (
      projectId: string,
      partial: Partial<ProjectRuntimePreferences>
    ): Promise<Project> => {
      const updated =
        await resolvedServices.projectService.updateRuntimePreferences(
          projectId,
          partial
        );
      syncUpdatedProject(updated);
      return updated;
    },
    [resolvedServices, syncUpdatedProject]
  );

  const exportProjectJSON = useCallback(
    async (projectId: string): Promise<string> => {
      return resolvedServices.projectService.exportProjectJSON(projectId);
    },
    [resolvedServices]
  );

  const saveSettings = useCallback(
    async (partial: Partial<Omit<AppSettings, "updatedAt">>) => {
      setError(null);
      const updated = await resolvedServices.settingsService.saveSettings(partial);
      setSettings(updated);
      return updated;
    },
    [resolvedServices]
  );

  const resetSettings = useCallback(async () => {
    setError(null);
    const updated = await resolvedServices.settingsService.resetSettings();
    setSettings(updated);
    return updated;
  }, [resolvedServices]);

  const refreshPlugins = useCallback(async (): Promise<InstalledPlugin[]> => {
    const loaded = await resolvedServices.pluginService.listInstalled();
    setPlugins(loaded);
    return loaded;
  }, [resolvedServices]);

  const installPlugin = useCallback(
    async (
      manifest: PluginManifest,
      permissions: readonly PluginPermission[]
    ): Promise<InstalledPlugin> => {
      setError(null);
      const installed = await resolvedServices.pluginService.install(
        manifest,
        permissions
      );
      setPlugins((current) =>
        [...current.filter((plugin) => plugin.id !== installed.id), installed]
          .sort((a, b) => a.manifest.name.localeCompare(b.manifest.name))
      );
      return installed;
    },
    [resolvedServices]
  );

  const setPluginEnabled = useCallback(
    async (pluginId: string, enabled: boolean): Promise<InstalledPlugin> => {
      setError(null);
      const updated = await resolvedServices.pluginService.setEnabled(
        pluginId,
        enabled
      );
      setPlugins((current) =>
        current.map((plugin) => (plugin.id === pluginId ? updated : plugin))
      );
      return updated;
    },
    [resolvedServices]
  );

  const uninstallPlugin = useCallback(
    async (pluginId: string): Promise<void> => {
      setError(null);
      await resolvedServices.pluginService.uninstall(pluginId);
      setPlugins((current) => current.filter((plugin) => plugin.id !== pluginId));
    },
    [resolvedServices]
  );

  const updatePluginPermissions = useCallback(
    async (
      pluginId: string,
      permissions: readonly PluginPermission[]
    ): Promise<InstalledPlugin> => {
      setError(null);
      const updated = await resolvedServices.pluginService.updatePermissions(
        pluginId,
        permissions
      );
      setPlugins((current) =>
        current.map((plugin) => (plugin.id === pluginId ? updated : plugin))
      );
      return updated;
    },
    [resolvedServices]
  );

  const installPluginPackage = useCallback(
    async (
      rawPackage: unknown,
      permissions: readonly PluginPermission[]
    ): Promise<InstalledPlugin> => {
      setError(null);
      const installed = await resolvedServices.pluginPackageManager.installPackage(
        rawPackage,
        permissions
      );
      setPlugins((current) =>
        [...current.filter((plugin) => plugin.id !== installed.id), installed]
          .sort((a, b) => a.manifest.name.localeCompare(b.manifest.name))
      );
      if (installed.enabled) {
        try {
          await resolvedServices.pluginRuntime.activatePlugin(
            installed,
            activeProject?.id
          );
        } catch {
          // Lifecycle state captures faulted status without crashing UI
        }
      }
      return installed;
    },
    [resolvedServices, activeProject?.id]
  );

  const upgradePluginPackage = useCallback(
    async (
      rawPackage: unknown,
      permissions: readonly PluginPermission[]
    ): Promise<InstalledPlugin> => {
      setError(null);
      const upgraded = await resolvedServices.pluginPackageManager.upgradePackage(
        rawPackage,
        permissions
      );
      setPlugins((current) =>
        current.map((plugin) => (plugin.id === upgraded.id ? upgraded : plugin))
      );
      return upgraded;
    },
    [resolvedServices]
  );

  const rollbackPlugin = useCallback(
    async (pluginId: string, backupId?: string): Promise<InstalledPlugin> => {
      setError(null);
      const restored = await resolvedServices.pluginPackageManager.rollbackPackage(
        pluginId,
        backupId
      );
      setPlugins((current) =>
        current.map((plugin) => (plugin.id === restored.id ? restored : plugin))
      );
      return restored;
    },
    [resolvedServices]
  );

  const listGenerationHistory = useCallback(
    async (projectId: string): Promise<GenerationRecord[]> => {
      return resolvedServices.generationOrchestrator.listHistory(projectId);
    },
    [resolvedServices]
  );

  const generatePlan = useCallback(
    async (
      request: GenerationRequest,
      callbacks?: GeneratePlanCallbacks,
      signal?: AbortSignal
    ): Promise<GenerationRecord> => {
      setError(null);
      return resolvedServices.generationOrchestrator.generatePlan(
        request,
        callbacks,
        signal
      );
    },
    [resolvedServices]
  );

  const applyGeneration = useCallback(
    async (
      recordId: string
    ): Promise<{ project: Project; record: GenerationRecord }> => {
      setError(null);
      const result =
        await resolvedServices.generationOrchestrator.applyGeneration(recordId);
      syncUpdatedProject(result.project);
      return result;
    },
    [resolvedServices, syncUpdatedProject]
  );

  const rollbackGeneration = useCallback(
    async (
      recordId: string
    ): Promise<{ project: Project; record: GenerationRecord }> => {
      setError(null);
      const result =
        await resolvedServices.generationOrchestrator.rollbackGeneration(recordId);
      syncUpdatedProject(result.project);
      return result;
    },
    [resolvedServices, syncUpdatedProject]
  );

  const value: AppContextValue = {
    view,
    setView,
    projects,
    activeProject,
    settings,
    backendInfo: resolvedServices.storage.backendInfo,
    aiRegistry: resolvedServices.aiRegistry,
    deploymentRegistry: resolvedServices.deploymentRegistry,
    plugins,
    pluginRuntime: resolvedServices.pluginRuntime,
    pluginPackageManager: resolvedServices.pluginPackageManager,
    localCatalogProvider: resolvedServices.localCatalogProvider,
    marketplaceService: resolvedServices.marketplaceService,
    gatewayClient: resolvedServices.gatewayClient,
    runtimeClient: resolvedServices.runtimeClient,
    gitClient: resolvedServices.gitClient,
    verificationClient: resolvedServices.verificationClient,
    gatewayHealth,
    providerReports,
    refreshGatewayStatus,
    isLoading,
    error,
    clearError: () => setError(null),
    refreshProjects,
    openProject,
    createProject,
    importProjectFromFiles,
    replaceProjectFiles,
    renameProject,
    deleteProject,
    createFile,
    updateFile,
    renameFile,
    duplicateFile,
    deleteFile,
    deleteFolder,
    updateRuntimePreferences,
    exportProjectJSON,
    saveSettings,
    resetSettings,
    listGenerationHistory,
    generatePlan,
    applyGeneration,
    rollbackGeneration,
    refreshPlugins,
    installPlugin,
    setPluginEnabled,
    uninstallPlugin,
    updatePluginPermissions,
    installPluginPackage,
    upgradePluginPackage,
    rollbackPlugin,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}
