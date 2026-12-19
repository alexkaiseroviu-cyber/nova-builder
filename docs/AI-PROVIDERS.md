# NOVA BUILDER — AI Providers Guide

## Supported Providers

| Provider ID | Adapter File | Auth Env Var | Streaming | Model Discovery | Notes |
| --- | --- | --- | --- | --- | --- |
| `openai` | `gateway/adapters/openaiAdapter.ts` | `OPENAI_API_KEY` | SSE | Yes (`/models`) | Supports custom OpenAI-compatible base URLs. |
| `anthropic` | `gateway/adapters/anthropicAdapter.ts` | `ANTHROPIC_API_KEY` | SSE | Yes (`/v1/models`) | Sends `anthropic-version: 2023-06-01`. |
| `gemini` | `gateway/adapters/geminiAdapter.ts` | `GEMINI_API_KEY` | SSE (`alt=sse`) | Yes (`/v1beta/models`) | Key sent in `x-goog-api-key` header only. |
| `ollama` | `gateway/adapters/ollamaAdapter.ts` | None | NDJSON | Yes (`/api/tags`) | Optional local server; consumes local CPU/GPU, RAM/VRAM, and energy. |
| `generic-http` | `gateway/adapters/genericHttpAdapter.ts` | Optional (`GENERIC_AI_API_KEY`) | None / SSE / NDJSON | No | Enforces HTTPS + SSRF protection. |

## Normalized Streaming Contract (`NovaStreamEvent`)

All providers emit identical SSE frames from `POST /api/ai/stream`:

```
event: start
data: {"type":"start","providerId":"openai","model":"gpt-4.1","startedAt":"..."}

event: delta
data: {"type":"delta","providerId":"openai","content":"Hello "}

event: done
data: {"type":"done","providerId":"openai","model":"gpt-4.1","content":"Hello world","latencyMs":412}
```

Errors during streaming emit:

```
event: error
data: {"type":"error","providerId":"openai","error":{"category":"rate_limit","message":"...","retryable":true}}
```

## Adding a Future Provider

1. Create `gateway/adapters/<yourProvider>Adapter.ts` implementing `AIProviderServerAdapter`.
2. Register it in `gateway/adapters/createDefaultAdapters.ts` (and add its browser fallback descriptor in `src/core/ai/builtinDescriptors.ts`).
3. Add its env var name to `ALLOWED_CREDENTIAL_ENV_VARS` in `gateway/env.ts` and placeholder to `.env.example`.
4. Add deterministic mocked HTTP tests in `src/test/`. No orchestration or UI rewrite is required.

## Known Provider-Specific Limitations

- **OpenAI / Anthropic / Gemini:** Require user-supplied API keys and are subject to each provider's billing, quotas, and rate limits.
- **Ollama:** Requires the user to install Ollama and pull models locally (`ollama pull <model>`). Missing models return `model_unavailable` with the list of installed models.
- **Generic HTTP:** Blocks private/loopback IPs, cloud metadata endpoints, non-HTTPS URLs (unless `NOVA_GENERIC_ALLOW_HTTP=true`), and unsafe redirects.
