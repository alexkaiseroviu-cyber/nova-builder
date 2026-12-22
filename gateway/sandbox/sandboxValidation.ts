import { existsSync, lstatSync, realpathSync } from "node:fs";
import path from "node:path";

export class SandboxSecurityError extends Error {
  public readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "SandboxSecurityError";
    this.code = code;
  }
}

const SAFE_PROJECT_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const SAFE_IMAGE_RE = /^[a-zA-Z0-9][a-zA-Z0-9._/:@-]{1,127}$/;

const FORBIDDEN_MOUNT_PREFIXES = [
  "/var/run/docker.sock",
  "/run/docker.sock",
  "/etc",
  "/proc",
  "/sys",
  "/dev",
  "/root",
  "/boot",
];

const AI_SECRET_ENV_PATTERNS = [
  /^OPENAI_/i,
  /^ANTHROPIC_/i,
  /^GEMINI_/i,
  /^GOOGLE_AI_/i,
  /^NOVA_GENERIC_AI_/i,
  /^VERCEL_TOKEN$/i,
  /^RENDER_API_KEY$/i,
  /^CLOUDFLARE_API_TOKEN$/i,
  /^GITHUB_TOKEN$/i,
];

export function validateSandboxProjectId(projectId: string): string {
  const trimmed = projectId.trim();
  if (!SAFE_PROJECT_ID_RE.test(trimmed)) {
    throw new SandboxSecurityError(
      "invalid_project_id",
      `Invalid sandbox project identifier "${projectId}". Must match ${SAFE_PROJECT_ID_RE.source}.`
    );
  }
  return trimmed;
}

export function validateContainerImage(image: string): string {
  const trimmed = image.trim();
  if (!SAFE_IMAGE_RE.test(trimmed) || trimmed.includes("..")) {
    throw new SandboxSecurityError(
      "invalid_image",
      `Invalid container image reference "${image}".`
    );
  }
  return trimmed;
}

export function validateSandboxMountPath(
  mountPath: string,
  allowedBaseDir: string
): string {
  if (!mountPath || mountPath.includes("\0")) {
    throw new SandboxSecurityError(
      "invalid_mount_path",
      "Mount path is empty or contains null bytes."
    );
  }

  const resolvedBase = path.resolve(allowedBaseDir);
  const resolvedMount = path.resolve(mountPath);

  if (resolvedMount === "/" || resolvedMount === path.parse(resolvedMount).root) {
    throw new SandboxSecurityError(
      "host_root_mount_forbidden",
      "Mounting the host filesystem root is strictly forbidden."
    );
  }

  for (const forbidden of FORBIDDEN_MOUNT_PREFIXES) {
    if (
      resolvedMount === forbidden ||
      resolvedMount.startsWith(`${forbidden}/`)
    ) {
      throw new SandboxSecurityError(
        "forbidden_host_path",
        `Mounting sensitive host path "${forbidden}" is strictly forbidden.`
      );
    }
  }

  const relative = path.relative(resolvedBase, resolvedMount);
  if (
    relative === "" ||
    relative.startsWith("..") ||
    path.isAbsolute(relative)
  ) {
    throw new SandboxSecurityError(
      "mount_outside_workspace_root",
      "Sandbox mount path must be a dedicated project directory inside the sandbox workspace root."
    );
  }

  if (existsSync(resolvedMount)) {
    const stat = lstatSync(resolvedMount);
    if (stat.isSymbolicLink()) {
      throw new SandboxSecurityError(
        "symlink_mount_forbidden",
        "Sandbox mount directory must not be a symbolic link."
      );
    }
    const realBase = existsSync(resolvedBase)
      ? realpathSync(resolvedBase)
      : resolvedBase;
    const realMount = realpathSync(resolvedMount);
    const realRel = path.relative(realBase, realMount);
    if (realRel.startsWith("..") || path.isAbsolute(realRel)) {
      throw new SandboxSecurityError(
        "symlink_escape_detected",
        "Resolved mount path escapes the sandbox workspace root."
      );
    }
  }

  return resolvedMount;
}

export function sanitizeContainerEnv(
  env: Record<string, string>
): Record<string, string> {
  const safe: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    if (AI_SECRET_ENV_PATTERNS.some((pattern) => pattern.test(key))) {
      continue;
    }
    safe[key] = value;
  }
  return safe;
}
