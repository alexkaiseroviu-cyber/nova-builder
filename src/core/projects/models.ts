import {
  PathValidationError,
  inferLanguageFromFilePath,
  validateRelativeFilePath,
} from "../filesystem/pathValidation.js";
import type { ProjectRuntimePreferences } from "../runtime/contracts.js";

export type ProjectTemplateId = "blank-ts" | "react-web" | "fullstack-api" | "fullstack-app";

export interface ProjectFile {
  path: string;
  content: string;
  language: string;
  updatedAt: string;
}

export interface ProjectMetadata {
  templateId: ProjectTemplateId;
  framework: string;
  schemaVersion: number;
  tags: string[];
  runtimePreferences?: ProjectRuntimePreferences;
}

export interface Project {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  updatedAt: string;
  metadata: ProjectMetadata;
  files: ProjectFile[];
}

export interface ProjectTemplate {
  id: ProjectTemplateId;
  name: string;
  framework: string;
  description: string;
  tags: string[];
  createStarterFiles: (projectName: string, timestamp: string) => ProjectFile[];
}

export interface CreateProjectInput {
  name: string;
  description?: string;
  templateId: ProjectTemplateId;
}

export interface ProjectExportBundle {
  format: "nova-builder-project";
  formatVersion: 1;
  exportedAt: string;
  project: Project;
}

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

const MAX_PROJECT_NAME_LENGTH = 80;
const MAX_DESCRIPTION_LENGTH = 300;

export function validateProjectName(rawName: string): string {
  const trimmed = rawName.trim();
  if (trimmed.length === 0) {
    throw new ValidationError("Project name cannot be empty.");
  }
  if (trimmed.length > MAX_PROJECT_NAME_LENGTH) {
    throw new ValidationError(
      `Project name must be at most ${MAX_PROJECT_NAME_LENGTH} characters.`
    );
  }
  return trimmed;
}

export function validateProjectDescription(rawDescription: string | undefined): string {
  const trimmed = (rawDescription ?? "").trim();
  if (trimmed.length > MAX_DESCRIPTION_LENGTH) {
    throw new ValidationError(
      `Project description must be at most ${MAX_DESCRIPTION_LENGTH} characters.`
    );
  }
  return trimmed;
}

export function validateFilePath(rawPath: string): string {
  try {
    return validateRelativeFilePath(rawPath, { allowLeadingSlash: true });
  } catch (err: unknown) {
    if (err instanceof PathValidationError) {
      throw new ValidationError((err instanceof Error ? err.message : String(err)));
    }
    throw err;
  }
}

export function inferLanguageFromPath(path: string): string {
  return inferLanguageFromFilePath(path);
}

export function toPackageSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.length > 0 ? slug : "nova-app";
}
