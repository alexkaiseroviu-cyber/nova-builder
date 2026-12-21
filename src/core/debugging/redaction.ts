/**
 * Client- and gateway-safe secret redaction and untrusted data fencing
 * for diagnostics, logs, and AI debugging prompts.
 */

const SECRET_PATTERNS: Array<{ pattern: RegExp; replacement: string }> = [
  // Bearer & Basic auth headers
  { pattern: /(Bearer\s+)[A-Za-z0-9._~+/-]{8,}=*/gi, replacement: "$1[REDACTED]" },
  { pattern: /(Basic\s+)[A-Za-z0-9+/=]{8,}/gi, replacement: "$1[REDACTED]" },
  // API key headers / assignments
  {
    pattern: /((?:x-api-key|x-goog-api-key|api[_-]?key|secret[_-]?key|access[_-]?token|auth[_-]?token|private[_-]?key|session[_-]?secret|password|passwd|db_password)["'\s:=]+)([^\s"'\]},;]{6,})/gi,
    replacement: "$1[REDACTED]",
  },
  // OpenAI / Anthropic keys
  { pattern: /sk-(?:proj-|ant-)?[A-Za-z0-9_-]{12,}/g, replacement: "[REDACTED]" },
  // GitHub tokens
  { pattern: /gh[pousr]_[A-Za-z0-9_]{16,}/g, replacement: "[REDACTED]" },
  { pattern: /github_pat_[A-Za-z0-9_]{20,}/g, replacement: "[REDACTED]" },
  // Google / Gemini API keys
  { pattern: /AIza[0-9A-Za-z_-]{20,}/g, replacement: "[REDACTED]" },
  // AWS access key IDs
  { pattern: /AKIA[0-9A-Z]{16}/g, replacement: "[REDACTED]" },
  // JWTs
  { pattern: /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, replacement: "[REDACTED_JWT]" },
  // Database URLs with embedded credentials (postgres://user:pass@host)
  {
    pattern: /((?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|https?):\/\/[^:\s/@]+:)([^@\s/]+)(@)/gi,
    replacement: "$1[REDACTED]$3",
  },
  // PEM private key blocks
  {
    pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    replacement: "[REDACTED_PRIVATE_KEY]",
  },
];

export function redactSensitiveText(
  input: string,
  extraSecrets: readonly string[] = []
): string {
  if (!input) return input;
  let output = input;

  for (const secret of extraSecrets) {
    const trimmed = secret?.trim();
    if (trimmed && trimmed.length >= 6) {
      output = output.split(trimmed).join("[REDACTED]");
    }
  }

  for (const { pattern, replacement } of SECRET_PATTERNS) {
    output = output.replace(pattern, replacement);
  }

  return output;
}

/**
 * Neutralizes prompt-injection attempts inside untrusted diagnostic messages
 * or source files by stripping control characters and escaping XML-like fence tags
 * used in the debugging prompt.
 */
export function sanitizeUntrustedDataForPrompt(
  input: string,
  maxChars = 12_000,
  extraSecrets: readonly string[] = []
): string {
  const redacted = redactSensitiveText(input, extraSecrets);
  // Remove null bytes and non-printable control characters except tab/LF/CR
  // eslint-disable-next-line no-control-regex
  const cleaned = redacted.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "");
  // Break any closing delimiter tags that an attacker might embed in diagnostics or code
  const escaped = cleaned
    .replace(/<\/?untrusted_diagnostics[^>]*>/gi, "[ESCAPED_TAG]")
    .replace(/<\/?untrusted_source_file[^>]*>/gi, "[ESCAPED_TAG]")
    .replace(/<\/?system[^>]*>/gi, "[ESCAPED_TAG]");

  if (escaped.length <= maxChars) return escaped;
  return `${escaped.slice(0, maxChars)}\n... [truncated ${escaped.length - maxChars} chars]`;
}

/**
 * Checks whether a relative file path is forbidden for AI debugging patches
 * (e.g., git internals, secrets, node_modules).
 */
export function isForbiddenDebugTargetPath(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, "/").replace(/^\.\//, "");
  const lower = normalized.toLowerCase();
  if (
    lower === ".git" ||
    lower.startsWith(".git/") ||
    lower.includes("/.git/") ||
    lower === "node_modules" ||
    lower.startsWith("node_modules/") ||
    lower.includes("/node_modules/")
  ) {
    return true;
  }
  const base = lower.split("/").pop() ?? "";
  if (
    base === ".env" ||
    base === ".env.local" ||
    base === ".env.production" ||
    base === ".env.secret" ||
    base.endsWith(".pem") ||
    base.endsWith(".key")
  ) {
    return true;
  }
  return false;
}
