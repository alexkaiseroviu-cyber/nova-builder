/**
 * Sensitive data redaction for plugin logs, runtime errors, and event payloads.
 * Ensures API keys, bearer tokens, passwords, and private credentials never leak
 * into plugin-visible outputs or diagnostic logs.
 */

const SECRET_PATTERNS: readonly { pattern: RegExp; replacement: string }[] = [
  { pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, replacement: "Bearer [REDACTED]" },
  { pattern: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{12,}/g, replacement: "[REDACTED_API_KEY]" },
  { pattern: /\bgh[pousr]_[A-Za-z0-9]{16,}/g, replacement: "[REDACTED_TOKEN]" },
  { pattern: /\bAIza[0-9A-Za-z_-]{20,}/g, replacement: "[REDACTED_API_KEY]" },
  { pattern: /\b(?:api[_-]?key|secret|token|password|authorization)\s*[:=]\s*["']?[A-Za-z0-9._~+/=-]{6,}["']?/gi, replacement: "[REDACTED_CREDENTIAL]" },
];

const SENSITIVE_KEY_PATTERN =
  /^(?:api[_-]?key|secret|token|password|passwd|authorization|auth|cookie|session|credential|private[_-]?key)$/i;

export function redactSensitiveText(input: string): string {
  let out = input;
  for (const rule of SECRET_PATTERNS) {
    out = out.replace(rule.pattern, rule.replacement);
  }
  return out;
}

export function redactSensitiveValue(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[MAX_DEPTH]";
  if (typeof value === "string") {
    return redactSensitiveText(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveValue(item, depth + 1));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactSensitiveValue(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}
