export type ProjectTemplateId = "blank-ts" | "react-web" | "fullstack-api";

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
const SAFE_PATH_SEGMENT = /^[a-zA-Z0-9._-]+$/;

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
  const normalized = rawPath.trim().replace(/^\/+/, "").replace(/\\/g, "/");
  if (normalized.length === 0) {
    throw new ValidationError("File path cannot be empty.");
  }
  if (normalized.endsWith("/")) {
    throw new ValidationError("File path must point to a file, not a directory.");
  }
  const segments = normalized.split("/");
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === "..") {
      throw new ValidationError(
        "File path cannot contain empty segments or directory traversal (..)."
      );
    }
    if (!SAFE_PATH_SEGMENT.test(segment)) {
      throw new ValidationError(
        `Invalid path segment "${segment}". Use letters, numbers, dots, hyphens, or underscores.`
      );
    }
  }
  return normalized;
}

export function inferLanguageFromPath(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith(".tsx")) return "tsx";
  if (lower.endsWith(".ts")) return "typescript";
  if (lower.endsWith(".jsx")) return "jsx";
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) {
    return "javascript";
  }
  if (lower.endsWith(".json")) return "json";
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "html";
  if (lower.endsWith(".css")) return "css";
  if (lower.endsWith(".md")) return "markdown";
  if (lower.endsWith(".yml") || lower.endsWith(".yaml")) return "yaml";
  if (lower.endsWith(".sql")) return "sql";
  if (lower.endsWith(".sh")) return "shell";
  return "plaintext";
}

export function toPackageSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.length > 0 ? slug : "nova-app";
}
