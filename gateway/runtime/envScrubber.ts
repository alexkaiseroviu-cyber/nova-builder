import { randomBytes } from "node:crypto";
import { isForbiddenProjectEnvKey } from "../../src/core/fullstack/envConfig.js";

const ALLOWED_BASE_ENV_KEYS = new Set([
  "PATH",
  "HOME",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LC_ALL",
  "TZ",
  "SYSTEMROOT",
  "COMSPEC",
]);

const SENSITIVE_KEY_FRAGMENT =
  /(KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|AUTH|OPENAI|ANTHROPIC|GEMINI|NVIDIA|AWS|AZURE|GCP|GITHUB|SLACK|DATABASE|DB_|STRIPE|PRIVATE)/i;

/**
 * Builds a strictly allowlisted environment for spawned runtime child processes.
 * Never inherits AI provider API keys, gateway credentials, or arbitrary host env vars.
 */
export function buildScrubbedRuntimeEnv(
  hostEnv: Record<string, string | undefined>,
  runtimeVars: Record<string, string>
): Record<string, string> {
  const scrubbed: Record<string, string> = {};

  for (const key of ALLOWED_BASE_ENV_KEYS) {
    const val = hostEnv[key];
    if (typeof val === "string" && !SENSITIVE_KEY_FRAGMENT.test(key)) {
      scrubbed[key] = val;
    }
  }

  scrubbed.NODE_ENV = "development";

  for (const [key, val] of Object.entries(runtimeVars)) {
    if (!key.startsWith("NOVA_RUNTIME_")) {
      throw new Error(
        `Runtime worker env var "${key}" must use the NOVA_RUNTIME_ prefix.`
      );
    }
    scrubbed[key] = val;
  }

  return scrubbed;
}

/**
 * Builds a scrubbed environment for a project's backend Node.js child process.
 * Strictly separates host/NOVA gateway credentials from project-scoped runtime vars.
 */
export function buildProjectBackendEnv(
  hostEnv: Record<string, string | undefined>,
  runtimeVars: Record<string, string>,
  projectEnvVars: Record<string, string> = {},
  options: {
    databasePath: string;
    port: number;
    sessionSecret?: string;
  }
): { env: Record<string, string>; secretValues: string[] } {
  const env = buildScrubbedRuntimeEnv(hostEnv, runtimeVars);
  const secretValues: string[] = [];

  // Controlled loopback & isolated data defaults
  env.HOST = "127.0.0.1";
  env.PORT = String(options.port);
  env.DATABASE_PATH = options.databasePath;

  // Per-project ephemeral signing secret unless overridden by user project env
  const sessionSecret =
    projectEnvVars.SESSION_SECRET && projectEnvVars.SESSION_SECRET.trim().length >= 16
      ? projectEnvVars.SESSION_SECRET.trim()
      : options.sessionSecret ?? randomBytes(32).toString("hex");
  env.SESSION_SECRET = sessionSecret;
  secretValues.push(sessionSecret);

  for (const [key, value] of Object.entries(projectEnvVars)) {
    if (isForbiddenProjectEnvKey(key)) continue;
    if (key === "HOST" || key === "PORT" || key === "DATABASE_PATH") continue;
    env[key] = value;
    if (SENSITIVE_KEY_FRAGMENT.test(key) && value.length >= 6) {
      secretValues.push(value);
    }
  }

  return { env, secretValues };
}
