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
