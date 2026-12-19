# NOVA BUILDER — Credential & Network Security

## 1. Credential Isolation Rules

- **Server-side environment only:** Provider API keys (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `GENERIC_AI_API_KEY`) are read exclusively by the Node.js gateway process from `.env` or environment variables.
- **Never in browser storage:** IndexedDB (`AppSettings`), project files, and exported `.nova-project.json` bundles never store API keys.
- **Browser secret rejection:** The gateway explicitly rejects JSON request bodies containing `apiKey`, `api_key`, `secret`, or `token` fields (HTTP 400).
- **Redaction:** `redactSecrets()` in `gateway/env.ts` strips configured env secret values, `Bearer` tokens, `x-api-key`/`x-goog-api-key` values, and `sk-...` tokens before returning any error message or diagnostic payload.
- **Git safety:** `.env` and `.env.*` are gitignored; `.env.example` contains fake placeholders only, which `isPlaceholderSecret()` explicitly treats as unconfigured.

## 2. Browser-to-Gateway Protections

- **Origin allowlist:** Requests carrying an `Origin` header not listed in `NOVA_GATEWAY_ALLOWED_ORIGINS` (defaulting to local Vite dev/preview origins) are rejected with HTTP 403.
- **Body size cap:** Requests larger than 256 KB are rejected with HTTP 413.
- **Strict schema validation:** `providerId`, `model`, and `messages` are validated before invoking any adapter.

## 3. Generic HTTP SSRF Protections (`gateway/ssrfGuard.ts`)

To prevent the configurable Generic HTTP provider from acting as an open internal proxy:

- Requires `https://` by default (rejects `file://`, `ftp://`, and `http://` unless `NOVA_GENERIC_ALLOW_HTTP=true`).
- Rejects URLs with embedded `user:pass@` credentials.
- Blocks loopback (`localhost`, `127.0.0.0/8`, `::1`), RFC1918 private networks (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), link-local and cloud metadata (`169.254.0.0/16`, `metadata.google.internal`, `fe80::/10`), CGNAT (`100.64.0.0/10`), IPv6 unique-local (`fc00::/7`), and IPv4-mapped IPv6 (`::ffff:...`, both dotted and WHATWG hex normalized forms).
- Blocks local gateway self-recursion.
- Resolves hostnames via DNS and rejects any record pointing to a blocked IP (mitigating DNS rebinding).
- Uses `redirect: "manual"` and re-validates every redirect hop (max 3 hops).

## 4. Honest Threat Model & Local Security Limitations

Running a local Node gateway protects API keys from browser bundle exposure, XSS exfiltration of `localStorage`/IndexedDB, and accidental inclusion in exported projects. **However, a local gateway does not protect credentials from a compromised local machine or malicious local processes** that can read `.env` or inspect local environment variables.

If the gateway is later hosted remotely, it must be deployed behind TLS, user authentication, per-user rate limiting, and a managed secret store (e.g., KMS/Vault).
