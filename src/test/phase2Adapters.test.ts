import { describe, expect, it, vi } from "vitest";
import { createDefaultServerProviderRegistry } from "../../gateway/adapters/createDefaultAdapters.js";
import type { GatewayRuntimeContext } from "../../gateway/registry.js";
import type { NovaStreamEvent } from "../core/ai/contracts";

function makeStreamResponse(chunks: string[], contentType = "text/event-stream"): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": contentType },
  });
}

function makeCtx(
  fetchImpl: typeof fetch,
  env: Record<string, string | undefined> = {}
): GatewayRuntimeContext {
  return {
    env,
    fetchImpl,
    dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    gatewayHost: "127.0.0.1",
    gatewayPort: 8787,
  };
}

describe("Phase 2 Server Provider Adapters (mocked HTTP)", () => {
  it("OpenAI adapter constructs requests, tests connection, and normalizes SSE stream", async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [{ id: "gpt-4.1" }, { id: "gpt-4o-mini" }] }), {
          status: 200,
        })
      )
      .mockResolvedValueOnce(
        makeStreamResponse([
          'data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"NOVA!"},"finish_reason":"stop"}]}\n\n',
          "data: [DONE]\n\n",
        ])
      );

    const registry = createDefaultServerProviderRegistry();
    const openai = registry.get("openai")!;
    const ctx = makeCtx(fetchMock, { OPENAI_API_KEY: "sk-test-openai-key-123456" });

    const testRes = await openai.testConnection({ providerId: "openai", model: "gpt-4.1" }, ctx);
    expect(testRes.ok).toBe(true);
    expect(testRes.discoveredModels).toContain("gpt-4.1");

    const events: NovaStreamEvent[] = [];
    await openai.stream(
      {
        providerId: "openai",
        model: "gpt-4.1",
        messages: [{ role: "user", content: "Say hi" }],
      },
      ctx,
      (evt) => events.push(evt)
    );

    expect(events.map((e) => e.type)).toEqual(["start", "delta", "delta", "done"]);
    const done = events.find((e) => e.type === "done");
    expect(done && done.type === "done" ? done.content : "").toBe("Hello NOVA!");
  });

  it("Anthropic adapter sends x-api-key + anthropic-version and normalizes SSE", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeStreamResponse([
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Claude "}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"ready"}}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n',
      ])
    );

    const registry = createDefaultServerProviderRegistry();
    const anthropic = registry.get("anthropic")!;
    const ctx = makeCtx(fetchMock, { ANTHROPIC_API_KEY: "sk-ant-test-key-123456" });

    const events: NovaStreamEvent[] = [];
    await anthropic.stream(
      {
        providerId: "anthropic",
        model: "claude-sonnet-4-5",
        messages: [
          { role: "system", content: "Be concise." },
          { role: "user", content: "Ping" },
        ],
      },
      ctx,
      (evt) => events.push(evt)
    );

    const callInit = fetchMock.mock.calls[0]?.[1];
    const headers = callInit?.headers as Record<string, string>;
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    expect(headers["x-api-key"]).toBe("sk-ant-test-key-123456");

    const done = events.find((e) => e.type === "done");
    expect(done && done.type === "done" ? done.content : "").toBe("Claude ready");
  });

  it("Gemini adapter uses x-goog-api-key header (never in URL) and normalizes SSE", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeStreamResponse([
        'data: {"candidates":[{"content":{"parts":[{"text":"Gemini "}]}}]}\n\n',
        'data: {"candidates":[{"content":{"parts":[{"text":"online"}]},"finishReason":"STOP"}]}\n\n',
      ])
    );

    const registry = createDefaultServerProviderRegistry();
    const gemini = registry.get("gemini")!;
    const ctx = makeCtx(fetchMock, { GEMINI_API_KEY: "gemini-secret-key-999999" });

    const events: NovaStreamEvent[] = [];
    await gemini.stream(
      {
        providerId: "gemini",
        model: "gemini-2.5-flash",
        messages: [{ role: "user", content: "Ping" }],
      },
      ctx,
      (evt) => events.push(evt)
    );

    const calledUrl = String(fetchMock.mock.calls[0]?.[0]);
    expect(calledUrl).not.toContain("gemini-secret-key");
    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers["x-goog-api-key"]).toBe("gemini-secret-key-999999");

    const done = events.find((e) => e.type === "done");
    expect(done && done.type === "done" ? done.content : "").toBe("Gemini online");
  });

  it("Ollama adapter detects missing local models and streams NDJSON", async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ models: [{ name: "llama3.2:latest" }] }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        makeStreamResponse(
          [
            '{"message":{"content":"Local "},"done":false}\n',
            '{"message":{"content":"OK"},"done":true,"done_reason":"stop"}\n',
          ],
          "application/x-ndjson"
        )
      );

    const registry = createDefaultServerProviderRegistry();
    const ollama = registry.get("ollama")!;
    const ctx = makeCtx(fetchMock);

    const missingModelRes = await ollama.testConnection(
      { providerId: "ollama", model: "qwen2.5-coder:7b" },
      ctx
    );
    expect(missingModelRes.ok).toBe(false);
    expect(missingModelRes.error?.category).toBe("model_unavailable");
    expect(missingModelRes.discoveredModels).toEqual(["llama3.2:latest"]);

    const events: NovaStreamEvent[] = [];
    await ollama.stream(
      {
        providerId: "ollama",
        model: "llama3.2:latest",
        messages: [{ role: "user", content: "Hi" }],
      },
      ctx,
      (evt) => events.push(evt)
    );
    const done = events.find((e) => e.type === "done");
    expect(done && done.type === "done" ? done.content : "").toBe("Local OK");
  });

  it("Generic HTTP adapter maps custom response paths and blocks unsafe redirects", async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ result: { output: "Custom OK" } }), {
          status: 200,
        })
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: "http://169.254.169.254/latest/meta-data/" },
        })
      );

    const registry = createDefaultServerProviderRegistry();
    const generic = registry.get("generic-http")!;
    const ctx = makeCtx(fetchMock, { GENERIC_AI_API_KEY: "gen-secret-123456" });

    const genRes = await generic.generate(
      {
        providerId: "generic-http",
        model: "my-model",
        messages: [{ role: "user", content: "Hello" }],
        genericHttp: {
          baseUrl: "https://api.example.com/infer",
          method: "POST",
          headers: { "X-Client": "nova" },
          authMode: "bearer_env",
          credentialEnvVar: "GENERIC_AI_API_KEY",
          requestFormat: "json_prompt",
          responsePath: "result.output",
          streamFormat: "none",
        },
      },
      ctx
    );
    expect(genRes.content).toBe("Custom OK");

    // Unsafe redirect to cloud metadata IP must be blocked
    await expect(
      generic.generate(
        {
          providerId: "generic-http",
          model: "my-model",
          messages: [{ role: "user", content: "Redirect test" }],
          genericHttp: {
            baseUrl: "https://api.example.com/redirect",
            method: "POST",
            headers: {},
            authMode: "none",
            requestFormat: "json_prompt",
            responsePath: "result.output",
            streamFormat: "none",
          },
        },
        ctx
      )
    ).rejects.toThrow(/Disallowed URL scheme|Blocked/i);
  });

  it("handles request timeouts and AbortController cancellation cleanly", async () => {
    const hangingFetch: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        });
      });

    const registry = createDefaultServerProviderRegistry();
    const openai = registry.get("openai")!;
    const ctx = makeCtx(hangingFetch, { OPENAI_API_KEY: "sk-test-timeout-123456" });

    await expect(
      openai.generate(
        {
          providerId: "openai",
          model: "gpt-4.1",
          messages: [{ role: "user", content: "Slow" }],
          timeoutMs: 40,
        },
        ctx
      )
    ).rejects.toMatchObject({ category: "timeout" });

    const abortController = new AbortController();
    setTimeout(() => abortController.abort(), 20);
    await expect(
      openai.generate(
        {
          providerId: "openai",
          model: "gpt-4.1",
          messages: [{ role: "user", content: "Cancel me" }],
          timeoutMs: 5_000,
        },
        ctx,
        abortController.signal
      )
    ).rejects.toMatchObject({ category: "timeout" });
  });
});
