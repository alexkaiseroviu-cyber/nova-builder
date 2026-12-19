// @vitest-environment node
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createGatewayServer } from "../../gateway/server.js";

describe("Local Node AI Gateway HTTP routes & security", () => {
  const activeServers: Array<{ close: (cb: () => void) => void }> = [];

  afterEach(async () => {
    while (activeServers.length > 0) {
      const srv = activeServers.pop()!;
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  async function startTestGateway(
    fetchImpl: typeof fetch = vi.fn<typeof fetch>(),
    env: Record<string, string | undefined> = {}
  ): Promise<string> {
    const { server } = createGatewayServer({
      host: "127.0.0.1",
      port: 0,
      env,
      fetchImpl,
      allowedOrigins: ["http://localhost:5173"],
    });
    activeServers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as AddressInfo;
    return `http://127.0.0.1:${addr.port}`;
  }

  it("serves /api/health and /api/ai/providers without leaking credentials", async () => {
    const baseUrl = await startTestGateway(vi.fn<typeof fetch>(), {
      OPENAI_API_KEY: "sk-live-never-expose-this-123456",
    });

    const healthRes = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: "http://localhost:5173" },
    });
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get("access-control-allow-origin")).toBe(
      "http://localhost:5173"
    );

    const providersRes = await fetch(`${baseUrl}/api/ai/providers`);
    const text = await providersRes.text();
    expect(providersRes.status).toBe(200);
    expect(text).not.toContain("sk-live-never-expose-this-123456");

    const parsed = JSON.parse(text) as {
      providers: Array<{ id: string; status: { credentialConfigured: boolean } }>;
    };
    const openai = parsed.providers.find((p) => p.id === "openai");
    expect(openai?.status.credentialConfigured).toBe(true);
  });

  it("rejects disallowed Origin headers with 403 and rejects raw apiKey in JSON body", async () => {
    const baseUrl = await startTestGateway();

    const badOrigin = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: "https://evil.example.com" },
    });
    expect(badOrigin.status).toBe(403);

    const rawSecretRes = await fetch(`${baseUrl}/api/ai/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        providerId: "openai",
        model: "gpt-4.1",
        apiKey: "sk-should-be-rejected",
        messages: [{ role: "user", content: "hi" }],
      }),
    });
    expect(rawSecretRes.status).toBe(400);
  });

  it("streams normalized SSE events from /api/ai/stream", async () => {
    const encoder = new TextEncoder();
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              encoder.encode('data: {"choices":[{"delta":{"content":"Streamed!"}}]}\n\n')
            );
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
          },
        }),
        { status: 200, headers: { "Content-Type": "text/event-stream" } }
      )
    );

    const baseUrl = await startTestGateway(fetchMock, {
      OPENAI_API_KEY: "sk-stream-test-123456",
    });

    const res = await fetch(`${baseUrl}/api/ai/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        providerId: "openai",
        model: "gpt-4.1",
        messages: [{ role: "user", content: "Test stream" }],
      }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const sseText = await res.text();
    expect(sseText).toContain("event: start");
    expect(sseText).toContain("event: delta");
    expect(sseText).toContain("Streamed!");
    expect(sseText).toContain("event: done");
  });
});
