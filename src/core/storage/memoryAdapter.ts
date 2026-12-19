import type { Project } from "../projects/models";
import type { AppSettings } from "../settings/models";
import type { NovaStorageAdapter, StorageBackendInfo } from "./storageAdapter";

export class MemoryStorageAdapter implements NovaStorageAdapter {
  private readonly projects = new Map<string, Project>();
  private settings: AppSettings | null = null;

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
  }

  public async loadSettings(): Promise<AppSettings | null> {
    return this.settings ? structuredClone(this.settings) : null;
  }

  public async saveSettings(settings: AppSettings): Promise<void> {
    this.settings = structuredClone(settings);
  }
}
