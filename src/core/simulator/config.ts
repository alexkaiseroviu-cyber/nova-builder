/**
 * Configuration and URL allowlist helpers for NOVA BUILDER's
 * OmniEmu iOS Simulator preview integration.
 */

export const DEFAULT_OMNIEMU_URL = "https://omniemu.vercel.app";
export const OMNIEMU_URL_STORAGE_KEY = "nova:ios-simulator:url";

export interface SimulatorUrlValidation {
  valid: boolean;
  normalizedUrl?: string;
  origin?: string;
  error?: string;
}

export interface PreviewUrlAllowlistResult {
  allowed: boolean;
  normalizedUrl?: string;
  origin?: string;
  error?: string;
}

/**
 * Resolves the initial OmniEmu URL from localStorage, Vite env, or the default production URL.
 */
export function resolveInitialOmniEmuUrl(
  storage?: Pick<Storage, "getItem"> | null,
  envUrl?: string
): string {
  try {
    const saved = storage?.getItem(OMNIEMU_URL_STORAGE_KEY)?.trim();
    if (saved) {
      const check = validateSimulatorUrl(saved);
      if (check.valid && check.normalizedUrl) {
        return check.normalizedUrl;
      }
    }
  } catch {
    // Ignore storage access failures in restricted environments
  }

  const trimmedEnv = envUrl?.trim();
  if (trimmedEnv) {
    const check = validateSimulatorUrl(trimmedEnv);
    if (check.valid && check.normalizedUrl) {
      return check.normalizedUrl;
    }
  }

  return DEFAULT_OMNIEMU_URL;
}

export function persistOmniEmuUrl(
  url: string,
  storage?: Pick<Storage, "setItem"> | null
): void {
  try {
    storage?.setItem(OMNIEMU_URL_STORAGE_KEY, url.trim());
  } catch {
    // Ignore storage quota / privacy errors
  }
}

/**
 * Validates the configured OmniEmu host URL (accepts localhost, 127.0.0.1,
 * Vercel preview deployments, or custom http/https deployments).
 */
export function validateSimulatorUrl(rawUrl: string): SimulatorUrlValidation {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return {
      valid: false,
      error: "OmniEmu URL is required.",
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      error: `Invalid OmniEmu URL: "${trimmed}". Enter a valid http:// or https:// URL.`,
    };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      valid: false,
      error: `Unsupported protocol "${parsed.protocol}". Only http:// and https:// URLs are allowed.`,
    };
  }

  return {
    valid: true,
    normalizedUrl: parsed.toString(),
    origin: parsed.origin,
  };
}

/**
 * Validates a preview URL against OmniEmu's app.mountPreviewUrl allowlist:
 * - http(s)://localhost:*
 * - http(s)://127.0.0.1:*
 * - http(s)://[::1]:*
 * - https://*.vercel.app
 * - https://*.omniemu.app
 * - Any origin explicitly passed in extraAllowedOrigins
 */
export function validateSimulatorPreviewUrl(
  rawUrl: string,
  extraAllowedOrigins: readonly string[] = []
): PreviewUrlAllowlistResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return {
      allowed: false,
      error: "Preview URL is empty.",
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      allowed: false,
      error: `Invalid preview URL: "${trimmed}".`,
    };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      allowed: false,
      error: `Blocked protocol "${parsed.protocol}". Only http:// and https:// preview URLs are allowed.`,
    };
  }

  if (parsed.username || parsed.password) {
    return {
      allowed: false,
      error: "Blocked preview URL containing embedded credentials.",
    };
  }

  const host = parsed.hostname.toLowerCase();
  const isLocal = host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  const isVercelOrOmni =
    parsed.protocol === "https:" &&
    ((host.endsWith(".vercel.app") && host.length > ".vercel.app".length) ||
      (host.endsWith(".omniemu.app") && host.length > ".omniemu.app".length));
  const isExplicit = extraAllowedOrigins.some(
    (origin) => origin.trim().toLowerCase() === parsed.origin.toLowerCase()
  );

  if (!isLocal && !isVercelOrOmni && !isExplicit) {
    return {
      allowed: false,
      error: `Preview URL origin "${parsed.origin}" is outside the OmniEmu allowlist (localhost, 127.0.0.1, https://*.vercel.app, or explicit allowedOrigins).`,
    };
  }

  return {
    allowed: true,
    normalizedUrl: parsed.toString(),
    origin: parsed.origin,
  };
}

/**
 * Builds the iframe embed URL for OmniEmu, preserving existing query parameters
 * while hinting iOS Simulator embed mode and optional device preset.
 */
export function buildOmniEmuEmbedUrl(
  baseUrl: string,
  options?: { presetId?: string; nonce?: number }
): string {
  const parsed = new URL(baseUrl);
  parsed.searchParams.set("machine", "iossim");
  if (options?.presetId) {
    parsed.searchParams.set("preset", options.presetId);
  }
  if (options?.nonce && options.nonce > 0) {
    parsed.searchParams.set("__nova_sim_r", String(options.nonce));
  }
  return parsed.toString();
}
