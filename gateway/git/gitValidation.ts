import { existsSync, lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import {
  PathValidationError,
  validateRelativeFilePath,
} from "../../src/core/filesystem/pathValidation.js";
import type { GitErrorCategory } from "../../src/core/git/contracts.js";
import { assertSafeExternalUrl, type DnsLookupFn } from "../ssrfGuard.js";

export class GitValidationError extends Error {
  public readonly category: GitErrorCategory;
  public readonly statusCode: number;

  constructor(
    message: string,
    category: GitErrorCategory = "security",
    statusCode = 400
  ) {
    super(message);
    this.name = "GitValidationError";
    this.category = category;
    this.statusCode = statusCode;
  }
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}
const PROJECT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const REMOTE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const DANGEROUS_SCHEME_RE = /^(?:ext::|fd::|ssh:|git:|file:|javascript:|data:|ftp:|ftps:|telnet:)/i;

export function sanitizeGitProjectId(projectId: string): string {
  const trimmed = projectId.trim();
  if (!trimmed || !PROJECT_ID_RE.test(trimmed) || trimmed.includes("..")) {
    throw new GitValidationError(
      "Invalid project ID for Git repository.",
      "security",
      400
    );
  }
  return trimmed;
}

export function validateGitRelativePath(rawPath: string): string {
  if (typeof rawPath !== "string" || !rawPath.trim()) {
    throw new GitValidationError("File path cannot be empty.", "security", 400);
  }
  if (rawPath.includes("\0") || hasControlChars(rawPath)) {
    throw new GitValidationError(
      "File path contains invalid control characters.",
      "security",
      400
    );
  }

  let normalized: string;
  try {
    normalized = validateRelativeFilePath(rawPath);
  } catch (err) {
    if (err instanceof PathValidationError) {
      throw new GitValidationError(err.message, "security", 400);
    }
    throw err;
  }

  const segments = normalized.split("/");
  if (segments.some((seg) => seg === ".git" || seg === ".gitmodules")) {
    throw new GitValidationError(
      `Path "${normalized}" cannot target internal Git metadata.`,
      "security",
      403
    );
  }

  return normalized;
}

export function validateGitBranchName(rawName: string): string {
  const name = rawName.trim();
  if (!name) {
    throw new GitValidationError(
      "Branch name cannot be empty.",
      "invalid-ref",
      400
    );
  }
  if (name.length > 128) {
    throw new GitValidationError(
      "Branch name cannot exceed 128 characters.",
      "invalid-ref",
      400
    );
  }
  if (name.startsWith("-")) {
    throw new GitValidationError(
      "Branch name cannot start with '-' (argument injection protection).",
      "security",
      400
    );
  }
  if (
    hasControlChars(name) ||
    /\s/.test(name) ||
    name.includes("..") ||
    name.includes("@{") ||
    name.includes("//") ||
    name.includes("\\") ||
    /[~^:?*[]/.test(name) ||
    name === "@" ||
    name.startsWith("/") ||
    name.endsWith("/") ||
    name.endsWith(".") ||
    name.endsWith(".lock")
  ) {
    throw new GitValidationError(
      `Invalid Git branch name "${name}".`,
      "invalid-ref",
      400
    );
  }

  for (const segment of name.split("/")) {
    if (!segment || segment.startsWith(".") || segment.endsWith(".lock")) {
      throw new GitValidationError(
        `Invalid Git branch name "${name}".`,
        "invalid-ref",
        400
      );
    }
  }

  return name;
}

export function validateGitRef(rawRef: string): string {
  const ref = rawRef.trim();
  if (!ref) {
    throw new GitValidationError(
      "Git reference cannot be empty.",
      "invalid-ref",
      400
    );
  }
  if (ref.length > 200) {
    throw new GitValidationError(
      "Git reference is too long.",
      "invalid-ref",
      400
    );
  }
  if (ref.startsWith("-")) {
    throw new GitValidationError(
      "Git reference cannot start with '-' (argument injection protection).",
      "security",
      400
    );
  }
  if (
    hasControlChars(ref) ||
    /\s/.test(ref) ||
    ref.includes("..") ||
    ref.includes("@{") ||
    ref.includes("\\") ||
    /[:?*[]/.test(ref)
  ) {
    throw new GitValidationError(
      `Invalid Git reference "${ref}".`,
      "invalid-ref",
      400
    );
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._/~^-]*$/.test(ref)) {
    throw new GitValidationError(
      `Invalid Git reference "${ref}".`,
      "invalid-ref",
      400
    );
  }
  return ref;
}

export function validateGitRemoteName(rawName: string): string {
  const name = rawName.trim();
  if (!name) {
    throw new GitValidationError(
      "Remote name cannot be empty.",
      "invalid-ref",
      400
    );
  }
  if (name.startsWith("-")) {
    throw new GitValidationError(
      "Remote name cannot start with '-' (argument injection protection).",
      "security",
      400
    );
  }
  if (!REMOTE_NAME_RE.test(name)) {
    throw new GitValidationError(
      `Invalid Git remote name "${name}". Use letters, numbers, '.', '_', or '-'.`,
      "invalid-ref",
      400
    );
  }
  return name;
}

export interface RemoteUrlValidationOptions {
  allowLocalPath?: boolean;
  allowedLocalRoots?: readonly string[];
  dnsLookup?: DnsLookupFn;
}

export function assertPathInsideRoot(rootDir: string, targetPath: string): string {
  const canonicalRoot = existsSync(rootDir)
    ? realpathSync(rootDir)
    : path.resolve(rootDir);
  const resolved = path.resolve(targetPath);
  const rootPrefix = canonicalRoot.endsWith(path.sep)
    ? canonicalRoot
    : canonicalRoot + path.sep;

  if (resolved !== canonicalRoot && !resolved.startsWith(rootPrefix)) {
    throw new GitValidationError(
      "Target path escapes the allowed directory boundary.",
      "security",
      403
    );
  }

  if (existsSync(resolved)) {
    const canonicalTarget = realpathSync(resolved);
    if (
      canonicalTarget !== canonicalRoot &&
      !canonicalTarget.startsWith(rootPrefix)
    ) {
      throw new GitValidationError(
        "Target path resolves via symlink outside the allowed boundary.",
        "security",
        403
      );
    }
    return canonicalTarget;
  }

  return resolved;
}

export function assertNoSymlinkEscape(rootDir: string, relativePath: string): string {
  const canonicalRoot = realpathSync(rootDir);
  const rootPrefix = canonicalRoot.endsWith(path.sep)
    ? canonicalRoot
    : canonicalRoot + path.sep;

  const segments = relativePath.split("/").filter(Boolean);
  let current = canonicalRoot;
  for (const segment of segments) {
    current = path.join(current, segment);
    if (existsSync(current)) {
      const st = lstatSync(current);
      if (st.isSymbolicLink()) {
        throw new GitValidationError(
          `Symlink blocked at "${relativePath}".`,
          "security",
          403
        );
      }
      const real = realpathSync(current);
      if (real !== canonicalRoot && !real.startsWith(rootPrefix)) {
        throw new GitValidationError(
          `Path "${relativePath}" escapes repository root.`,
          "security",
          403
        );
      }
    }
  }
  return current;
}

export async function validateGitRemoteUrl(
  rawUrl: string,
  options: RemoteUrlValidationOptions = {}
): Promise<string> {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new GitValidationError("Remote URL cannot be empty.", "security", 400);
  }
  if (trimmed.startsWith("-")) {
    throw new GitValidationError(
      "Remote URL cannot start with '-' (argument injection protection).",
      "security",
      400
    );
  }
  if (hasControlChars(trimmed) || /\s/.test(trimmed)) {
    throw new GitValidationError(
      "Remote URL contains invalid whitespace or control characters.",
      "security",
      400
    );
  }
  if (DANGEROUS_SCHEME_RE.test(trimmed)) {
    throw new GitValidationError(
      "Blocked unsafe Git remote protocol. Only HTTPS remotes are supported.",
      "security",
      403
    );
  }

  // Local path remotes are only permitted when explicitly enabled (e.g. local bare-repo tests)
  const looksLikeUrl = /^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmed);
  if (!looksLikeUrl) {
    if (!options.allowLocalPath) {
      throw new GitValidationError(
        "Only HTTPS remote URLs are allowed. Local filesystem remotes are disabled.",
        "security",
        403
      );
    }
    const resolvedLocal = path.resolve(trimmed);
    if (!existsSync(resolvedLocal)) {
      throw new GitValidationError(
        `Local remote path does not exist: "${trimmed}".`,
        "invalid-ref",
        400
      );
    }
    const canonicalLocal = realpathSync(resolvedLocal);
    if (options.allowedLocalRoots && options.allowedLocalRoots.length > 0) {
      const insideAllowed = options.allowedLocalRoots.some((root) => {
        try {
          assertPathInsideRoot(root, canonicalLocal);
          return true;
        } catch {
          return false;
        }
      });
      if (!insideAllowed) {
        throw new GitValidationError(
          "Local remote path is outside the permitted directory boundaries.",
          "security",
          403
        );
      }
    }
    return canonicalLocal;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new GitValidationError("Invalid Git remote URL.", "security", 400);
  }

  if (parsed.protocol !== "https:") {
    throw new GitValidationError(
      `Unsupported protocol "${parsed.protocol}". Only https:// Git remotes are permitted.`,
      "security",
      403
    );
  }

  if (parsed.username || parsed.password) {
    throw new GitValidationError(
      "Embedded credentials in remote URLs are forbidden. Configure GITHUB_TOKEN or GIT_TOKEN in the local gateway .env instead.",
      "security",
      400
    );
  }

  try {
    await assertSafeExternalUrl(parsed.toString(), "git", {
      dnsLookup: options.dnsLookup,
    });
  } catch (err) {
    throw new GitValidationError(
      err instanceof Error ? err.message : "Blocked unsafe remote host.",
      "security",
      403
    );
  }

  return parsed.toString();
}

export function validateCommitMessage(rawMessage: string): string {
  const trimmed = rawMessage.trim();
  if (!trimmed) {
    throw new GitValidationError(
      "Commit message cannot be empty.",
      "invalid-ref",
      400
    );
  }
  if (trimmed.length > 4000) {
    throw new GitValidationError(
      "Commit message cannot exceed 4,000 characters.",
      "invalid-ref",
      400
    );
  }
  if (trimmed.includes("\0")) {
    throw new GitValidationError(
      "Commit message contains invalid null bytes.",
      "security",
      400
    );
  }
  return trimmed;
}

export function detectConflictMarkers(content: string): {
  hasMarkers: boolean;
  count: number;
} {
  let count = 0;
  for (const line of content.split(/\r?\n/)) {
    if (
      /^<{7}(?:\s|$)/.test(line) ||
      /^={7}$/.test(line) ||
      /^>{7}(?:\s|$)/.test(line)
    ) {
      count += 1;
    }
  }
  return { hasMarkers: count > 0, count };
}
