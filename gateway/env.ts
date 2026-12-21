import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export const ALLOWED_CREDENTIAL_ENV_VARS = new Set<string>([
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "GENERIC_AI_API_KEY",
  "VERCEL_TOKEN",
  "RENDER_API_KEY",
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_ACCOUNT_ID",
  "DATABASE_URL",
  "GITHUB_TOKEN",
  "GIT_TOKEN",
]);

const PLACEHOLDER_PREFIXES = [
  "sk-replace-",
  "sk-ant-replace-",
  "replace-with-",
  "your-",
  "changeme",
];

export function loadDotEnvFile(
  envPath: string = resolve(process.cwd(), ".env"),
  targetEnv: Record<string, string | undefined> = process.env
): void {
  if (!existsSync(envPath)) return;
  const content = readFileSync(envPath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in targetEnv) || targetEnv[key] === undefined) {
      targetEnv[key] = value;
    }
  }
}

export function isPlaceholderSecret(value: string): boolean {
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return true;
  return PLACEHOLDER_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

export function readConfiguredCredential(
  envVarName: string,
  env: Record<string, string | undefined> = process.env
): string | null {
  if (!ALLOWED_CREDENTIAL_ENV_VARS.has(envVarName)) {
    return null;
  }
  const value = env[envVarName]?.trim();
  if (!value || isPlaceholderSecret(value)) {
    return null;
  }
  return value;
}

export function redactSecrets(
  input: string,
  env: Record<string, string | undefined> = process.env,
  extraSecrets: readonly string[] = []
): string {
  let output = input;

  for (const varName of ALLOWED_CREDENTIAL_ENV_VARS) {
    const val = env[varName]?.trim();
    if (val && val.length >= 6) {
      output = output.split(val).join("[REDACTED]");
    }
  }

  for (const secret of extraSecrets) {
    if (secret && secret.length >= 6) {
      output = output.split(secret).join("[REDACTED]");
    }
  }

  // Redact common Authorization / API key / Git token shapes
  output = output.replace(
    /(Bearer\s+)[A-Za-z0-9._~+/-]{8,}=*/gi,
    "$1[REDACTED]"
  );
  output = output.replace(
    /(Basic\s+)[A-Za-z0-9+/=]{8,}/gi,
    "$1[REDACTED]"
  );
  output = output.replace(
    /((?:x-api-key|x-goog-api-key|api[_-]?key)["'\s:=]+)[A-Za-z0-9._~+/-]{8,}=*/gi,
    "$1[REDACTED]"
  );
  output = output.replace(/sk-(?:ant-)?[A-Za-z0-9_-]{12,}/g, "[REDACTED]");
  output = output.replace(
    /\b(?:gh[pousr]_[A-Za-z0-9_]{10,}|github_pat_[A-Za-z0-9_]{10,})\b/g,
    "[REDACTED]"
  );
  output = output.replace(
    /(postgres(?:ql)?:\/\/[^:\s"']+:)[^@\s"']+(@)/gi,
    "$1[REDACTED]$2"
  );
  output = output.replace(
    /(https?:\/\/[^:\s"/@]+:)[^@\s"']+(@)/gi,
    "$1[REDACTED]$2"
  );

  return output;
}
