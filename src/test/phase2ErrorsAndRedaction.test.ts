import { describe, expect, it } from "vitest";
import {
  isPlaceholderSecret,
  readConfiguredCredential,
  redactSecrets,
} from "../../gateway/env.js";
import {
  normalizeHttpError,
  normalizeThrownError,
} from "../../gateway/errors.js";
import { NovaProviderError } from "../core/ai/contracts";

describe("Credential handling & redaction", () => {
  it("rejects placeholder values and non-allowlisted env vars", () => {
    const env = {
      OPENAI_API_KEY: "sk-replace-with-your-openai-key",
      ANTHROPIC_API_KEY: "sk-ant-real-secret-value-123456",
      RANDOM_VAR: "some-value",
    };

    expect(isPlaceholderSecret("sk-replace-me")).toBe(true);
    expect(readConfiguredCredential("OPENAI_API_KEY", env)).toBeNull();
    expect(readConfiguredCredential("ANTHROPIC_API_KEY", env)).toBe(
      "sk-ant-real-secret-value-123456"
    );
    expect(readConfiguredCredential("RANDOM_VAR", env)).toBeNull();
  });

  it("redacts env secrets and bearer/API key tokens from error messages", () => {
    const env = {
      OPENAI_API_KEY: "sk-live-supersecret-987654321",
      GEMINI_API_KEY: "AIzaSySecretGeminiKeyValue999",
    };

    const leaked =
      "Failed calling API with Bearer sk-live-supersecret-987654321 and x-goog-api-key: AIzaSySecretGeminiKeyValue999";
    const safe = redactSecrets(leaked, env);

    expect(safe).not.toContain("sk-live-supersecret-987654321");
    expect(safe).not.toContain("AIzaSySecretGeminiKeyValue999");
    expect(safe).toContain("[REDACTED]");
  });
});

describe("Normalized provider errors", () => {
  it("maps HTTP statuses to normalized categories and redacts secrets", () => {
    const env = { OPENAI_API_KEY: "sk-secret-token-abcdef123456" };

    expect(normalizeHttpError("openai", 401, "Invalid key sk-secret-token-abcdef123456", env)).toMatchObject({
      category: "authentication_error",
      retryable: false,
    });
    expect(
      normalizeHttpError("openai", 401, "Invalid key sk-secret-token-abcdef123456", env).details
    ).not.toContain("sk-secret-token-abcdef123456");

    expect(normalizeHttpError("openai", 429, "Rate limit exceeded").category).toBe("rate_limit");
    expect(normalizeHttpError("openai", 408, "Timed out").category).toBe("timeout");
    expect(normalizeHttpError("openai", 404, "model gpt-99 not found").category).toBe("model_unavailable");
    expect(normalizeHttpError("openai", 400, "invalid temperature").category).toBe("invalid_request");
    expect(normalizeHttpError("openai", 503, "down").category).toBe("provider_unavailable");
    expect(normalizeHttpError("openai", 418, "teapot").category).toBe("unknown_provider_error");
  });

  it("normalizes thrown network, timeout, and NovaProviderError instances", () => {
    const netErr = normalizeThrownError("ollama", new Error("connect ECONNREFUSED 127.0.0.1:11434"));
    expect(netErr.category).toBe("provider_unavailable");

    const timeoutErr = normalizeThrownError("openai", new Error("Request timed out"));
    expect(timeoutErr.category).toBe("timeout");

    const existing = new NovaProviderError({
      category: "streaming_error",
      providerId: "anthropic",
      retryable: true,
      message: "Stream broken",
    });
    expect(normalizeThrownError("anthropic", existing).category).toBe("streaming_error");
  });
});
