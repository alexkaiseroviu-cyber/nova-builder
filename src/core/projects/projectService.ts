import { isSecretEnvFile } from "../fullstack/envConfig";
import type { ProjectRuntimePreferences } from "../runtime/contracts";
import {
  PathValidationError,
  buildDuplicatePath,
  isPathInsideFolder,
  validateFolderPath,
} from "../filesystem/pathValidation";
import type { ProjectStorageAdapter } from "../storage/storageAdapter";
import {
  type CreateProjectInput,
  type Project,
  type ProjectExportBundle,
  type ProjectFile,
  ValidationError,
  inferLanguageFromPath,
  validateFilePath,
  validateProjectDescription,
  validateProjectName,
} from "./models";
import { getProjectTemplate } from "./templates";

function generateProjectId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `proj_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export class ProjectNotFoundError extends Error {
  constructor(projectId: string) {
    super(`Project "${projectId}" was not found.`);
    this.name = "ProjectNotFoundError";
  }
}

export class ProjectService {
  private readonly storage: ProjectStorageAdapter;

  constructor(storage: ProjectStorageAdapter) {
    this.storage = storage;
  }

  public get backendInfo() {
    return this.storage.backendInfo;
  }

  public async listProjects(): Promise<Project[]> {
    return this.storage.listProjects();
  }

  public async getProject(id: string): Promise<Project | null> {
    return this.storage.getProject(id);
  }

  public async createProject(input: CreateProjectInput): Promise<Project> {
    const name = validateProjectName(input.name);
    const description = validateProjectDescription(input.description);
    const template = getProjectTemplate(input.templateId);
    const now = new Date().toISOString();

    const project: Project = {
      id: generateProjectId(),
      name,
      description,
      createdAt: now,
      updatedAt: now,
      metadata: {
        templateId: template.id,
        framework: template.framework,
        schemaVersion: 1,
        tags: [...template.tags],
      },
      files: template.createStarterFiles(name, now),
    };

    await this.storage.saveProject(project);
    return project;
  }

  public async renameProject(id: string, rawName: string): Promise<Project> {
    const existing = await this.requireProject(id);
    const nextName = validateProjectName(rawName);
    const updated: Project = {
      ...existing,
      name: nextName,
      updatedAt: new Date().toISOString(),
    };
    await this.storage.saveProject(updated);
    return updated;
  }

  public async updateProjectDescription(
    id: string,
    rawDescription: string
  ): Promise<Project> {
    const existing = await this.requireProject(id);
    const updated: Project = {
      ...existing,
      description: validateProjectDescription(rawDescription),
      updatedAt: new Date().toISOString(),
    };
    await this.storage.saveProject(updated);
    return updated;
  }

  public async deleteProject(id: string): Promise<void> {
    await this.requireProject(id);
    await this.storage.deleteProject(id);
  }

  public async createFile(
    projectId: string,
    rawPath: string,
    content: string = ""
  ): Promise<Project> {
    const existing = await this.requireProject(projectId);
    const path = validateFilePath(rawPath);

    if (existing.files.some((file) => file.path === path)) {
      throw new ValidationError(`A file already exists at "${path}".`);
    }

    const now = new Date().toISOString();
    const newFile: ProjectFile = {
      path,
      content,
      language: inferLanguageFromPath(path),
      updatedAt: now,
    };

    const updated: Project = {
      ...existing,
      updatedAt: now,
      files: [...existing.files, newFile].sort((a, b) =>
        a.path.localeCompare(b.path)
      ),
    };
    await this.storage.saveProject(updated);
    return updated;
  }

  public async updateFile(
    projectId: string,
    filePath: string,
    content: string
  ): Promise<Project> {
    const existing = await this.requireProject(projectId);
    const normalized = validateFilePath(filePath);
    const targetIndex = existing.files.findIndex((f) => f.path === normalized);
    if (targetIndex === -1) {
      throw new ValidationError(`File "${normalized}" does not exist in project.`);
    }

    const now = new Date().toISOString();
    const nextFiles = existing.files.map((file, idx) =>
      idx === targetIndex ? { ...file, content, updatedAt: now } : file
    );

    const updated: Project = {
      ...existing,
      updatedAt: now,
      files: nextFiles,
    };
    await this.storage.saveProject(updated);
    return updated;
  }

  public async renameFile(
    projectId: string,
    oldPath: string,
    rawNewPath: string
  ): Promise<Project> {
    const existing = await this.requireProject(projectId);
    const normalizedOld = validateFilePath(oldPath);
    const normalizedNew = validateFilePath(rawNewPath);

    const source = existing.files.find((f) => f.path === normalizedOld);
    if (!source) {
      throw new ValidationError(`File "${normalizedOld}" does not exist in project.`);
    }
    if (
      normalizedOld !== normalizedNew &&
      existing.files.some((f) => f.path === normalizedNew)
    ) {
      throw new ValidationError(`A file already exists at "${normalizedNew}".`);
    }

    const now = new Date().toISOString();
    const nextFiles = existing.files
      .map((file) =>
        file.path === normalizedOld
          ? {
              ...file,
              path: normalizedNew,
              language: inferLanguageFromPath(normalizedNew),
              updatedAt: now,
            }
          : file
      )
      .sort((a, b) => a.path.localeCompare(b.path));

    const updated: Project = {
      ...existing,
      updatedAt: now,
      files: nextFiles,
    };
    await this.storage.saveProject(updated);
    return updated;
  }

  public async deleteFile(projectId: string, filePath: string): Promise<Project> {
    const existing = await this.requireProject(projectId);
    const normalized = validateFilePath(filePath);
    const nextFiles = existing.files.filter((file) => file.path !== normalized);
    if (nextFiles.length === existing.files.length) {
      throw new ValidationError(`File "${normalized}" does not exist in project.`);
    }

    const updated: Project = {
      ...existing,
      updatedAt: new Date().toISOString(),
      files: nextFiles,
    };
    await this.storage.saveProject(updated);
    return updated;
  }

  public async duplicateFile(
    projectId: string,
    sourcePath: string,
    rawTargetPath?: string
  ): Promise<{ project: Project; duplicatedPath: string }> {
    const existing = await this.requireProject(projectId);
    const normalizedSource = validateFilePath(sourcePath);
    const source = existing.files.find((f) => f.path === normalizedSource);
    if (!source) {
      throw new ValidationError(
        `File "${normalizedSource}" does not exist in project.`
      );
    }

    const existingPaths = new Set(existing.files.map((f) => f.path));
    let targetPath: string;
    if (rawTargetPath !== undefined) {
      targetPath = validateFilePath(rawTargetPath);
      if (existingPaths.has(targetPath)) {
        throw new ValidationError(`A file already exists at "${targetPath}".`);
      }
    } else {
      try {
        targetPath = buildDuplicatePath(normalizedSource, existingPaths);
      } catch (err) {
        if (err instanceof PathValidationError) {
          throw new ValidationError(err.message);
        }
        throw err;
      }
    }

    const now = new Date().toISOString();
    const copyFile: ProjectFile = {
      path: targetPath,
      content: source.content,
      language: inferLanguageFromPath(targetPath),
      updatedAt: now,
    };

    const updated: Project = {
      ...existing,
      updatedAt: now,
      files: [...existing.files, copyFile].sort((a, b) =>
        a.path.localeCompare(b.path)
      ),
    };
    await this.storage.saveProject(updated);
    return { project: updated, duplicatedPath: targetPath };
  }

  public async deleteFolder(
    projectId: string,
    rawFolderPath: string
  ): Promise<{ project: Project; deletedPaths: string[] }> {
    const existing = await this.requireProject(projectId);
    let normalizedFolder: string;
    try {
      normalizedFolder = validateFolderPath(rawFolderPath);
    } catch (err) {
      if (err instanceof PathValidationError) {
        throw new ValidationError(err.message);
      }
      throw err;
    }

    const deletedPaths: string[] = [];
    const remainingFiles: ProjectFile[] = [];

    for (const file of existing.files) {
      if (isPathInsideFolder(file.path, normalizedFolder)) {
        deletedPaths.push(file.path);
      } else {
        remainingFiles.push(file);
      }
    }

    if (deletedPaths.length === 0) {
      throw new ValidationError(
        `Folder "${normalizedFolder}" does not contain any files.`
      );
    }

    const updated: Project = {
      ...existing,
      updatedAt: new Date().toISOString(),
      files: remainingFiles,
    };
    await this.storage.saveProject(updated);
    return { project: updated, deletedPaths };
  }

  public async replaceProjectFiles(
    projectId: string,
    nextFiles: readonly { path: string; content: string }[]
  ): Promise<Project> {
    const existing = await this.requireProject(projectId);
    const now = new Date().toISOString();
    const mapped: ProjectFile[] = nextFiles
      .map((f) => {
        const cleanPath = validateFilePath(f.path);
        return {
          path: cleanPath,
          content: f.content,
          language: inferLanguageFromPath(cleanPath),
          updatedAt: now,
        };
      })
      .sort((a, b) => a.path.localeCompare(b.path));

    const updated: Project = {
      ...existing,
      updatedAt: now,
      files: mapped,
    };
    await this.storage.saveProject(updated);
    return updated;
  }

  public async createProjectFromImportedFiles(input: {
    id?: string;
    name: string;
    description?: string;
    framework: string;
    templateId?: Project["metadata"]["templateId"];
    tags?: string[];
    files: readonly { path: string; content: string }[];
  }): Promise<Project> {
    const name = validateProjectName(input.name);
    const description = validateProjectDescription(input.description);
    const now = new Date().toISOString();
    const mapped: ProjectFile[] = input.files
      .map((f) => {
        const cleanPath = validateFilePath(f.path);
        return {
          path: cleanPath,
          content: f.content,
          language: inferLanguageFromPath(cleanPath),
          updatedAt: now,
        };
      })
      .sort((a, b) => a.path.localeCompare(b.path));

    const project: Project = {
      id: input.id?.trim() || crypto.randomUUID(),
      name,
      description,
      createdAt: now,
      updatedAt: now,
      metadata: {
        templateId: input.templateId ?? "react-web",
        framework: input.framework || "TypeScript",
        schemaVersion: 1,
        tags: input.tags ?? ["imported", "git"],
      },
      files: mapped,
    };
    await this.storage.saveProject(project);
    return project;
  }

  public async updateRuntimePreferences(
    projectId: string,
    partial: Partial<ProjectRuntimePreferences>
  ): Promise<Project> {
    const existing = await this.requireProject(projectId);
    const updated: Project = {
      ...existing,
      updatedAt: new Date().toISOString(),
      metadata: {
        ...existing.metadata,
        runtimePreferences: {
          ...(existing.metadata.runtimePreferences ?? {}),
          ...partial,
        },
      },
    };
    await this.storage.saveProject(updated);
    return updated;
  }

  public async exportProjectJSON(projectId: string): Promise<string> {
    const project = await this.requireProject(projectId);
    // Exclude secret .env files from exported bundles by default (keep .env.example)
    const sanitizedProject: Project = {
      ...project,
      files: project.files.filter((file) => !isSecretEnvFile(file.path)),
    };
    const bundle: ProjectExportBundle = {
      format: "nova-builder-project",
      formatVersion: 1,
      exportedAt: new Date().toISOString(),
      project: sanitizedProject,
    };
    return JSON.stringify(bundle, null, 2);
  }

  private async requireProject(id: string): Promise<Project> {
    const project = await this.storage.getProject(id);
    if (!project) {
      throw new ProjectNotFoundError(id);
    }
    return project;
  }
}
