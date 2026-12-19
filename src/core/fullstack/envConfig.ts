import type {
  ProjectEnvValidationReport,
  ProjectEnvVariable,
  RuntimeFileInput,
} from "../runtime/contracts.js";

const ENV_KEY_REGEX = /^[A-Z][A-Z0-9_]{0,63}$/;

const SECRET_KEY_PATTERN =
  /(SECRET|PASSWORD|PASSWD|TOKEN|KEY|PRIVATE|CREDENTIAL|AUTH|COOKIE|SIGNING)/i;

const FORBIDDEN_HOST_ENV_KEYS = new Set([
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "NVIDIA_API_KEY",
  "NOVA_GATEWAY_TOKEN",
  "NOVA_GATEWAY_SECRET",
  "NOVA_RUNTIME_TOKEN",
  "NOVA_RUNTIME_WORKSPACE",
  "NOVA_RUNTIME_RESOLVE_ROOT",
  "PATH",
  "HOME",
  "NODE_OPTIONS",
  "LD_PRELOAD",
]);

export function isSecretEnvKey(key: string): boolean {
  return SECRET_KEY_PATTERN.test(key);
}

export function isFrontendPublicEnvKey(key: string): boolean {
  return key.startsWith("VITE_") || key.startsWith("PUBLIC_");
}

export function isForbiddenProjectEnvKey(key: string): boolean {
  const upper = key.trim().toUpperCase();
  if (FORBIDDEN_HOST_ENV_KEYS.has(upper)) return true;
  if (upper.startsWith("NOVA_RUNTIME_") || upper.startsWith("NOVA_GATEWAY_")) {
    return true;
  }
  return false;
}

export function isEnvTemplateFile(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/").replace(/^\/+/, "");
  return (
    normalized === ".env.example" ||
    normalized.endsWith("/.env.example") ||
    normalized === ".env.sample" ||
    normalized.endsWith("/.env.sample")
  );
}

export function isSecretEnvFile(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (isEnvTemplateFile(normalized)) return false;
  return normalized.startsWith(".env") || normalized.includes("/.env");
}

export function parseEnvExample(content: string): ProjectEnvVariable[] {
  const vars: ProjectEnvVariable[] = [];
  const seen = new Set<string>();
  const lines = content.split(/\r?\n/);
  let pendingComment: string | undefined;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      pendingComment = undefined;
      continue;
    }
    if (trimmed.startsWith("#")) {
      const commentText = trimmed.replace(/^#+\s*/, "").trim();
      pendingComment = commentText || undefined;
      continue;
    }

    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) {
      pendingComment = undefined;
      continue;
    }

    const key = trimmed.slice(0, eqIdx).trim();
    if (!ENV_KEY_REGEX.test(key) || seen.has(key)) {
      pendingComment = undefined;
      continue;
    }

    seen.add(key);
    const rawVal = trimmed.slice(eqIdx + 1).trim();
    const unquoted = rawVal.replace(/^["']|["']$/g, "");
    const scope = isFrontendPublicEnvKey(key)
      ? "frontend-public"
      : "backend-private";
    const required =
      unquoted.length === 0 ||
      /^(change[-_]?me|your[-_]|replace[-_]?me|<.*>)$/i.test(unquoted) ||
      Boolean(pendingComment && /required/i.test(pendingComment));

    vars.push({
      key,
      defaultValue: unquoted,
      scope,
      required,
      isSecret: isSecretEnvKey(key),
      ...(pendingComment ? { description: pendingComment } : {}),
    });
    pendingComment = undefined;
  }

  return vars;
}

export function validateProjectEnv(
  files: readonly RuntimeFileInput[],
  configuredValues: Record<string, string> = {}
): ProjectEnvValidationReport {
  const envExample = files.find((f) => isEnvTemplateFile(f.path));
  const variables = envExample ? parseEnvExample(envExample.content) : [];
  const missingRequired: string[] = [];
  const warnings: string[] = [];

  for (const v of variables) {
    if (v.scope === "frontend-public" && v.isSecret) {
      warnings.push(
        `Variable "${v.key}" looks like a secret but uses a frontend-public prefix (VITE_/PUBLIC_). Never expose secrets to browser bundles.`
      );
    }

    const configured = configuredValues[v.key]?.trim();
    const hasUsableDefault =
      v.defaultValue.length > 0 &&
      !/^(change[-_]?me|your[-_]|replace[-_]?me|<.*>)$/i.test(v.defaultValue);

    // SESSION_SECRET and DATABASE_PATH are auto-provisioned per local runtime when omitted
    const autoProvisioned =
      v.key === "SESSION_SECRET" ||
      v.key === "DATABASE_PATH" ||
      v.key === "PORT" ||
      v.key === "HOST";

    if (v.required && !configured && !hasUsableDefault && !autoProvisioned) {
      missingRequired.push(v.key);
    }
  }

  for (const key of Object.keys(configuredValues)) {
    if (!ENV_KEY_REGEX.test(key)) {
      warnings.push(`Ignored invalid environment variable name "${key}".`);
    } else if (isForbiddenProjectEnvKey(key)) {
      warnings.push(
        `Blocked forbidden environment variable "${key}". NOVA gateway and host secrets cannot be overridden.`
      );
    }
  }

  return { variables, missingRequired, warnings };
}

export function sanitizeProjectEnvMap(
  raw: Record<string, string> | undefined
): { valid: boolean; envVars: Record<string, string>; errors: string[] } {
  const envVars: Record<string, string> = {};
  const errors: string[] = [];
  if (!raw) return { valid: true, envVars, errors };

  const entries = Object.entries(raw);
  if (entries.length > 64) {
    errors.push("At most 64 project environment variables are allowed.");
    return { valid: false, envVars, errors };
  }

  for (const [key, value] of entries) {
    if (!ENV_KEY_REGEX.test(key)) {
      errors.push(`Invalid environment variable key "${key}". Use UPPER_SNAKE_CASE.`);
      continue;
    }
    if (isForbiddenProjectEnvKey(key)) {
      errors.push(`Environment variable "${key}" is reserved and cannot be set.`);
      continue;
    }
    if (typeof value !== "string" || value.length > 2048 || value.includes("\0")) {
      errors.push(`Invalid value for environment variable "${key}".`);
      continue;
    }
    envVars[key] = value;
  }

  return { valid: errors.length === 0, envVars, errors };
}

export function maskSecretValue(value: string): string {
  if (!value) return "";
  if (value.length <= 4) return "••••";
  return `${value.slice(0, 2)}••••${value.slice(-2)}`;
}

export function redactKnownSecrets(
  text: string,
  secretValues: readonly string[]
): string {
  let out = text;
  for (const secret of secretValues) {
    if (secret && secret.length >= 6) {
      out = out.split(secret).join("[REDACTED]");
    }
  }
  return out;
}
