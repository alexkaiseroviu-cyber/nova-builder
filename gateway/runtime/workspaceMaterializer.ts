import { isSecretEnvFile } from "../../src/core/fullstack/envConfig.js";
import {
  lstatSync,
  mkdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  PathValidationError,
  validateRelativeFilePath,
} from "../../src/core/filesystem/pathValidation.js";
import { isIgnoredRuntimePath } from "../../src/core/runtime/compatibility.js";
import type { RuntimeFileInput } from "../../src/core/runtime/contracts.js";

export class WorkspaceSecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceSecurityError";
  }
}

function sanitizeProjectId(projectId: string): string {
  const trimmed = projectId.trim();
  if (!trimmed || trimmed.includes("..") || trimmed.includes("/") || trimmed.includes("\\")) {
    throw new WorkspaceSecurityError(`Invalid projectId "${projectId}".`);
  }
  const safe = trimmed.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
  if (!safe) {
    throw new WorkspaceSecurityError("projectId must contain alphanumeric characters.");
  }
  return safe;
}

export class WorkspaceMaterializer {
  public readonly baseRoot: string;

  constructor(baseRoot?: string) {
    const rawRoot =
      baseRoot ??
      path.join(tmpdir(), `nova-builder-runtime-${process.pid}`);
    mkdirSync(rawRoot, { recursive: true, mode: 0o700 });
    this.baseRoot = realpathSync(rawRoot);
  }

  public getProjectRoot(projectId: string): string {
    const safeId = sanitizeProjectId(projectId);
    const candidate = path.resolve(this.baseRoot, safeId);
    if (!candidate.startsWith(this.baseRoot + path.sep)) {
      throw new WorkspaceSecurityError("Project workspace escaped runtime base root.");
    }
    return candidate;
  }

  public resolveSafeFilePath(projectRoot: string, rawRelativePath: string): string {
    let normalized: string;
    try {
      normalized = validateRelativeFilePath(rawRelativePath);
    } catch (err) {
      throw new WorkspaceSecurityError(
        err instanceof PathValidationError ? err.message : "Invalid file path."
      );
    }

    if (isSecretEnvFile(normalized)) {
      throw new WorkspaceSecurityError(
        `Refusing to materialize forbidden secret file "${normalized}".`
      );
    }

    const resolved = path.resolve(projectRoot, normalized);
    if (
      resolved !== projectRoot &&
      !resolved.startsWith(projectRoot + path.sep)
    ) {
      throw new WorkspaceSecurityError(
        `Path "${rawRelativePath}" escapes the project workspace root.`
      );
    }

    // Reject symlinks on any existing ancestor or target inside projectRoot
    const parts = normalized.split("/");
    let current = projectRoot;
    for (const part of parts) {
      current = path.join(current, part);
      try {
        const stat = lstatSync(current);
        if (stat.isSymbolicLink()) {
          throw new WorkspaceSecurityError(
            `Symlink detected at "${normalized}"; symlinks are forbidden inside runtime workspaces.`
          );
        }
      } catch (err) {
        if (err instanceof WorkspaceSecurityError) throw err;
        // ENOENT is expected for files/dirs not yet created
        break;
      }
    }

    return resolved;
  }

  public materializeProject(
    projectId: string,
    files: readonly RuntimeFileInput[]
  ): string {
    const projectRoot = this.getProjectRoot(projectId);
    rmSync(projectRoot, { recursive: true, force: true });
    mkdirSync(projectRoot, { recursive: true, mode: 0o700 });
    const realProjectRoot = realpathSync(projectRoot);

    this.writeFiles(realProjectRoot, files);
    return realProjectRoot;
  }

  public syncFiles(
    projectRoot: string,
    files: readonly RuntimeFileInput[],
    deletedPaths: readonly string[] = []
  ): string[] {
    const changedPaths: string[] = [];

    for (const rawPath of deletedPaths) {
      if (isIgnoredRuntimePath(rawPath)) continue;
      const target = this.resolveSafeFilePath(projectRoot, rawPath);
      rmSync(target, { force: true });
      changedPaths.push(rawPath);
    }

    const written = this.writeFiles(projectRoot, files);
    changedPaths.push(...written);
    return changedPaths;
  }

  private writeFiles(
    projectRoot: string,
    files: readonly RuntimeFileInput[]
  ): string[] {
    const written: string[] = [];
    for (const file of files) {
      if (isIgnoredRuntimePath(file.path)) continue;
      const target = this.resolveSafeFilePath(projectRoot, file.path);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, file.content, "utf8");
      written.push(file.path);
    }
    return written;
  }

  public cleanupProject(projectId: string): void {
    try {
      const projectRoot = this.getProjectRoot(projectId);
      rmSync(projectRoot, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors on invalid/non-existent dirs
    }
  }

  public cleanupAll(): void {
    try {
      rmSync(this.baseRoot, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  }
}
