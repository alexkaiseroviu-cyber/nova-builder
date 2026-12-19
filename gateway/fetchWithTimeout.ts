import { NovaProviderError } from "../src/core/ai/contracts.js";

export interface TimedFetchOptions {
  providerId: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  validateRedirectUrl?: (nextUrl: string) => Promise<void>;
  maxRedirects?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;

export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  options: TimedFetchOptions
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxRedirects = options.maxRedirects ?? 3;

  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onCallerAbort = () => {
    controller.abort();
  };

  if (options.signal) {
    if (options.signal.aborted) {
      clearTimeout(timer);
      throw new NovaProviderError({
        category: "timeout",
        providerId: options.providerId,
        retryable: false,
        message: `Request to "${options.providerId}" was cancelled.`,
      });
    }
    options.signal.addEventListener("abort", onCallerAbort, { once: true });
  }

  try {
    let currentUrl = url;
    let redirectCount = 0;

    while (true) {
      const response = await fetchImpl(currentUrl, {
        ...init,
        signal: controller.signal,
        redirect: options.validateRedirectUrl ? "manual" : init.redirect,
      });

      if (
        options.validateRedirectUrl &&
        response.status >= 300 &&
        response.status < 400
      ) {
        const location = response.headers.get("location");
        if (!location) {
          return response;
        }
        if (redirectCount >= maxRedirects) {
          throw new NovaProviderError({
            category: "configuration_error",
            providerId: options.providerId,
            retryable: false,
            message: `Exceeded maximum redirect limit (${maxRedirects}).`,
          });
        }
        const resolvedNext = new URL(location, currentUrl).toString();
        await options.validateRedirectUrl(resolvedNext);
        currentUrl = resolvedNext;
        redirectCount += 1;
        continue;
      }

      return response;
    }
  } catch (err) {
    if (err instanceof NovaProviderError) {
      throw err;
    }
    if (timedOut) {
      throw new NovaProviderError({
        category: "timeout",
        providerId: options.providerId,
        retryable: true,
        message: `Request to "${options.providerId}" timed out after ${timeoutMs}ms.`,
      });
    }
    if (options.signal?.aborted) {
      throw new NovaProviderError({
        category: "timeout",
        providerId: options.providerId,
        retryable: false,
        message: `Request to "${options.providerId}" was cancelled by client.`,
      });
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (options.signal) {
      options.signal.removeEventListener("abort", onCallerAbort);
    }
  }
}
