import {
  NovaProviderError,
  type NovaProviderErrorCategory,
} from "../src/core/ai/contracts.js";
import { redactSecrets } from "./env.js";

export function normalizeHttpError(
  providerId: string,
  statusCode: number,
  rawBody: string,
  env?: Record<string, string | undefined>
): NovaProviderError {
  const safeBody = redactSecrets(rawBody.slice(0, 600), env);
  const lower = safeBody.toLowerCase();

  let category: NovaProviderErrorCategory = "unknown_provider_error";
  let retryable = false;
  let message = `Provider "${providerId}" returned HTTP ${statusCode}.`;

  if (statusCode === 401 || statusCode === 403) {
    category = "authentication_error";
    message = `Authentication failed for "${providerId}" (HTTP ${statusCode}). Verify your server-side API key.`;
  } else if (statusCode === 429) {
    category = "rate_limit";
    retryable = true;
    message = `Rate limit or quota exceeded for "${providerId}" (HTTP 429). Retry after a short delay.`;
  } else if (statusCode === 408 || statusCode === 504) {
    category = "timeout";
    retryable = true;
    message = `Request to "${providerId}" timed out upstream (HTTP ${statusCode}).`;
  } else if (
    statusCode === 404 &&
    (lower.includes("model") || lower.includes("not found"))
  ) {
    category = "model_unavailable";
    message = `Requested model is not available on "${providerId}" (HTTP 404).`;
  } else if (statusCode === 400 || statusCode === 422) {
    if (
      lower.includes("model") &&
      (lower.includes("not found") ||
        lower.includes("does not exist") ||
        lower.includes("unsupported"))
    ) {
      category = "model_unavailable";
      message = `Model is unavailable or unsupported on "${providerId}".`;
    } else {
      category = "invalid_request";
      message = `Provider "${providerId}" rejected the request (HTTP ${statusCode}).`;
    }
  } else if (statusCode >= 500) {
    category = "provider_unavailable";
    retryable = true;
    message = `Provider "${providerId}" is temporarily unavailable (HTTP ${statusCode}).`;
  }

  return new NovaProviderError({
    category,
    providerId,
    statusCode,
    retryable,
    message,
    details: safeBody || undefined,
  });
}

export function normalizeThrownError(
  providerId: string,
  err: unknown,
  env?: Record<string, string | undefined>
): NovaProviderError {
  if (err instanceof NovaProviderError) {
    return new NovaProviderError({
      ...err.toJSON(),
      message: redactSecrets(err.message, env),
      details: err.details ? redactSecrets(err.details, env) : undefined,
    });
  }

  if (err instanceof Error) {
    const safeMsg = redactSecrets(err.message, env);
    if (err.name === "TimeoutError" || safeMsg.toLowerCase().includes("timed out")) {
      return new NovaProviderError({
        category: "timeout",
        providerId,
        retryable: true,
        message: safeMsg || `Request to "${providerId}" timed out.`,
      });
    }
    if (err.name === "AbortError") {
      return new NovaProviderError({
        category: "timeout",
        providerId,
        retryable: false,
        message: `Request to "${providerId}" was cancelled.`,
      });
    }
    if (
      safeMsg.includes("ECONNREFUSED") ||
      safeMsg.includes("ENOTFOUND") ||
      safeMsg.includes("fetch failed") ||
      safeMsg.includes("EHOSTUNREACH")
    ) {
      return new NovaProviderError({
        category: "provider_unavailable",
        providerId,
        retryable: true,
        message: `Could not reach "${providerId}" endpoint. Verify the endpoint URL and network connectivity.`,
        details: safeMsg,
      });
    }

    return new NovaProviderError({
      category: "unknown_provider_error",
      providerId,
      retryable: false,
      message: safeMsg || `Unexpected error from "${providerId}".`,
    });
  }

  return new NovaProviderError({
    category: "unknown_provider_error",
    providerId,
    retryable: false,
    message: `Unexpected error from "${providerId}".`,
  });
}
