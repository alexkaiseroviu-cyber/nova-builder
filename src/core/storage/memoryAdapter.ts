import type { GenerationRecord } from "../generation/models";
import type { Project } from "../projects/models";
import type { AppSettings } from "../settings/models";
import type { InstalledPlugin } from "../plugins/contracts";
import type { NovaStorageAdapter, StorageBackendInfo } from "./storageAdapter";

export class MemoryStorageAdapter implements NovaStorageAdapter {
  private readonly projects = new Map<string, Project>();
  private readonly generations = new Map<string, GenerationRecord>();
  private settings: AppSettings | null = null;
  private readonly plugins = new Map<string, InstalledPlugin>();

  public readonly backendInfo: StorageBackendInfo = {
    id: "memory",
    label: "In-Memory Storage (Non-Persistent)",
    persistent: false,
    details:
      "Ephemeral in-memory store used for automated tests or environments without IndexedDB.",
  };

  public async listProjects(): Promise<Project[]> {
    return Array.from(this.projects.values())
      .map((project) => structuredClone(project))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  public async getProject(id: string): Promise<Project | null> {
    const found = this.projects.get(id);
    return found ? structuredClone(found) : null;
  }

  public async saveProject(project: Project): Promise<void> {
    this.projects.set(project.id, structuredClone(project));
  }

  public async deleteProject(id: string): Promise<void> {
    this.projects.delete(id);
    await this.deleteGenerationsForProject(id);
  }

  public async loadSettings(): Promise<AppSettings | null> {
    return this.settings ? structuredClone(this.settings) : null;
  }

  public async saveSettings(settings: AppSettings): Promise<void> {
    this.settings = structuredClone(settings);
  }

  public async listGenerations(projectId: string): Promise<GenerationRecord[]> {
    return Array.from(this.generations.values())
      .filter((r) => r.projectId === projectId)
      .map((r) => structuredClone(r))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  public async getGeneration(id: string): Promise<GenerationRecord | null> {
    const found = this.generations.get(id);
    return found ? structuredClone(found) : null;
  }

  public async saveGeneration(record: GenerationRecord): Promise<void> {
    this.generations.set(record.id, structuredClone(record));
  }

  public async listPlugins(): Promise<InstalledPlugin[]> {
    return Array.from(this.plugins.values())
      .map((plugin) => structuredClone(plugin))
      .sort((a, b) => a.manifest.name.localeCompare(b.manifest.name));
  }

  public async getPlugin(id: string): Promise<InstalledPlugin | null> {
    const found = this.plugins.get(id);
    return found ? structuredClone(found) : null;
  }

  public async savePlugin(plugin: InstalledPlugin): Promise<void> {
    this.plugins.set(plugin.id, structuredClone(plugin));
  }

  public async deletePlugin(id: string): Promise<void> {
    this.plugins.delete(id);
  }

  public async deleteGenerationsForProject(projectId: string): Promise<void> {
    for (const [key, value] of this.generations.entries()) {
      if (value.projectId === projectId) {
        this.generations.delete(key);
      }
    }
  }
}
