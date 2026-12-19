export class PathValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PathValidationError";
  }
}

export const MAX_FILE_PATH_LENGTH = 260;
const SAFE_PATH_SEGMENT = /^[a-zA-Z0-9._-]+$/;
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:/;

/**
 * Canonical relative file path validator shared across filesystem CRUD,
 * project models, and Phase 3 AI generation response parsing / apply.
 */
export function validateRelativeFilePath(
  rawPath: unknown,
  options: { allowLeadingSlash?: boolean } = {}
): string {
  if (typeof rawPath !== "string") {
    throw new PathValidationError("File path must be a string.");
  }
  if (rawPath.includes("\0")) {
    throw new PathValidationError("File path contains an illegal null byte.");
  }

  const trimmed = rawPath.trim();
  if (trimmed.length === 0) {
    throw new PathValidationError("File path cannot be empty.");
  }
  if (WINDOWS_DRIVE_RE.test(trimmed)) {
    throw new PathValidationError(
      `Absolute file path "${trimmed}" is not allowed. Paths must be relative to the project root.`
    );
  }
  if (!options.allowLeadingSlash && (trimmed.startsWith("/") || trimmed.startsWith("\\"))) {
    throw new PathValidationError(
      `Absolute file path "${trimmed}" is not allowed. Paths must be relative to the project root.`
    );
  }

  const normalized = (
    options.allowLeadingSlash ? trimmed.replace(/^\/+/, "") : trimmed
  ).replace(/\\/g, "/");

  if (normalized.length === 0) {
    throw new PathValidationError("File path cannot be empty.");
  }
  if (normalized.length > MAX_FILE_PATH_LENGTH) {
    throw new PathValidationError(
      `File path exceeds maximum length of ${MAX_FILE_PATH_LENGTH} characters.`
    );
  }
  if (normalized.endsWith("/")) {
    throw new PathValidationError("File path must point to a file, not a directory.");
  }

  const segments = normalized.split("/");
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === "..") {
      throw new PathValidationError(
        "File path cannot contain empty segments or directory traversal (..)."
      );
    }
    if (!SAFE_PATH_SEGMENT.test(segment)) {
      throw new PathValidationError(
        `Invalid path segment "${segment}". Use letters, numbers, dots, hyphens, or underscores.`
      );
    }
  }

  return normalized;
}

export function validateFolderPath(rawFolderPath: unknown): string {
  if (typeof rawFolderPath !== "string") {
    throw new PathValidationError("Folder path must be a string.");
  }
  if (rawFolderPath.includes("\0")) {
    throw new PathValidationError("Folder path contains an illegal null byte.");
  }
  const trimmed = rawFolderPath.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (trimmed.length === 0) {
    throw new PathValidationError("Folder path cannot be empty.");
  }
  if (trimmed.startsWith("/") || WINDOWS_DRIVE_RE.test(trimmed)) {
    throw new PathValidationError(
      `Absolute folder path "${trimmed}" is not allowed.`
    );
  }
  return validateRelativeFilePath(trimmed);
}

export function getParentFolder(filePath: string): string {
  const idx = filePath.lastIndexOf("/");
  return idx === -1 ? "" : filePath.slice(0, idx);
}

export function getBaseName(filePath: string): string {
  const idx = filePath.lastIndexOf("/");
  return idx === -1 ? filePath : filePath.slice(idx + 1);
}

export function isPathInsideFolder(filePath: string, folderPath: string): boolean {
  const cleanFolder = folderPath.replace(/\/+$/, "");
  if (!cleanFolder) return true;
  return filePath === cleanFolder || filePath.startsWith(`${cleanFolder}/`);
}

export function buildDuplicatePath(
  sourcePath: string,
  existingPaths: ReadonlySet<string>
): string {
  const parent = getParentFolder(sourcePath);
  const base = getBaseName(sourcePath);
  const dotIdx = base.lastIndexOf(".");
  const stem = dotIdx > 0 ? base.slice(0, dotIdx) : base;
  const ext = dotIdx > 0 ? base.slice(dotIdx) : "";

  for (let attempt = 1; attempt <= 100; attempt += 1) {
    const suffix = attempt === 1 ? ".copy" : `.copy${attempt}`;
    const candidateBase = `${stem}${suffix}${ext}`;
    const candidate = parent ? `${parent}/${candidateBase}` : candidateBase;
    if (!existingPaths.has(candidate)) {
      return validateRelativeFilePath(candidate);
    }
  }

  throw new PathValidationError(
    `Could not generate a unique duplicate filename for "${sourcePath}".`
  );
}

export function inferLanguageFromFilePath(path: string): string {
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
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "markdown";
  if (lower.endsWith(".yml") || lower.endsWith(".yaml")) return "yaml";
  if (lower.endsWith(".sql")) return "sql";
  if (lower.endsWith(".sh")) return "shell";
  return "plaintext";
}
