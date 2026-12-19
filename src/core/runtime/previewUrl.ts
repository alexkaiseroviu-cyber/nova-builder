const ALLOWED_PREVIEW_HOSTS = new Set(["127.0.0.1", "localhost"]);

export interface PreviewUrlValidationResult {
  valid: boolean;
  normalizedUrl: string | null;
  origin: string | null;
  reason?: string;
}

/**
 * Strictly validates that a runtime preview URL points to an HTTP loopback endpoint.
 * Rejects non-HTTP protocols (javascript:, data:, file:), remote hosts, and embedded credentials.
 */
export function validatePreviewUrl(rawUrl: string | null | undefined): PreviewUrlValidationResult {
  if (!rawUrl || typeof rawUrl !== "string") {
    return { valid: false, normalizedUrl: null, origin: null, reason: "Preview URL is empty." };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { valid: false, normalizedUrl: null, origin: null, reason: "Preview URL is malformed." };
  }

  if (parsed.protocol !== "http:") {
    return {
      valid: false,
      normalizedUrl: null,
      origin: null,
      reason: `Preview URL protocol "${parsed.protocol}" is not permitted; only http: loopback URLs are allowed.`,
    };
  }

  if (parsed.username || parsed.password) {
    return {
      valid: false,
      normalizedUrl: null,
      origin: null,
      reason: "Preview URL must not contain credentials.",
    };
  }

  if (!ALLOWED_PREVIEW_HOSTS.has(parsed.hostname.toLowerCase())) {
    return {
      valid: false,
      normalizedUrl: null,
      origin: null,
      reason: `Preview host "${parsed.hostname}" is not a loopback address.`,
    };
  }

  const portNum = Number(parsed.port);
  if (!parsed.port || !Number.isInteger(portNum) || portNum < 1024 || portNum > 65535) {
    return {
      valid: false,
      normalizedUrl: null,
      origin: null,
      reason: "Preview URL must specify a valid non-privileged port (1024-65535).",
    };
  }

  return {
    valid: true,
    normalizedUrl: parsed.toString(),
    origin: parsed.origin,
  };
}
