import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { GatewayAIClient } from "../core/ai/gatewayClient";
import { MemoryStorageAdapter } from "../core/storage/memoryAdapter";
import { createAppServices } from "../state/appServices";

describe("Phase 2 Settings UI — Gateway, Connection Tests & Streaming Playground", () => {
  it("runs provider connection tests and streams responses in the playground", async () => {
    const user = userEvent.setup();
    const encoder = new TextEncoder();

    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/health")) {
        return new Response(JSON.stringify({ status: "ok", version: "0.2.0" }), {
          status: 200,
        });
      }
      if (url.endsWith("/api/ai/providers")) {
        return new Response(
          JSON.stringify({
            providers: [
              {
                id: "openai",
                name: "OpenAI",
                kind: "openai",
                defaultModels: ["gpt-4.1"],
                defaultBaseUrl: "https://api.openai.com/v1",
                credentialEnvVar: "OPENAI_API_KEY",
                capabilities: {
                  streaming: true,
                  toolCalling: true,
                  structuredOutput: true,
                  vision: true,
                  localExecution: false,
                  requiresApiKey: true,
                  supportsCustomEndpoint: true,
                  supportsModelDiscovery: true,
                  notes: "OpenAI via gateway",
                },
                status: {
                  providerId: "openai",
                  availability: "ready",
                  credentialConfigured: true,
                  credentialEnvVar: "OPENAI_API_KEY",
                  summary: "Credential configured in gateway environment",
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes("/api/ai/providers/openai/test")) {
        return new Response(
          JSON.stringify({
            ok: true,
            providerId: "openai",
            availability: "ready",
            message: "Connected to OpenAI (2 models listed).",
            latencyMs: 42,
            discoveredModels: ["gpt-4.1", "gpt-4o-mini"],
            checkedAt: new Date().toISOString(),
          }),
          { status: 200 }
        );
      }
      if (url.endsWith("/api/ai/stream")) {
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  'event: delta\ndata: {"type":"delta","providerId":"openai","content":"Connected to NOVA!"}\n\n'
                )
              );
              controller.enqueue(
                encoder.encode(
                  'event: done\ndata: {"type":"done","providerId":"openai","model":"gpt-4.1","content":"Connected to NOVA!","latencyMs":35}\n\n'
                )
              );
              controller.close();
            },
          }),
          { status: 200, headers: { "Content-Type": "text/event-stream" } }
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const services = createAppServices(
      new MemoryStorageAdapter(),
      new GatewayAIClient("", mockFetch)
    );

    render(<App services={services} />);
    await user.click(screen.getByRole("button", { name: /^Settings$/i }));

    expect(
      await screen.findByText(/Local AI Gateway Online/i)
    ).toBeInTheDocument();

    // Run connection test
    await user.click(
      screen.getByRole("button", { name: /Test Provider Connection/i })
    );
    expect(
      await screen.findByText("Connected to OpenAI (2 models listed).")
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "gpt-4o-mini" })).toBeInTheDocument();

    // Run streaming playground
    await user.click(
      screen.getByRole("button", { name: /Stream Test Request/i })
    );
    expect(await screen.findByText("Connected to NOVA!")).toBeInTheDocument();
  });

  it("shows honest offline state when the local gateway is not running", async () => {
    const user = userEvent.setup();
    const failingFetch = vi.fn<typeof fetch>().mockRejectedValue(new Error("ECONNREFUSED"));
    const services = createAppServices(
      new MemoryStorageAdapter(),
      new GatewayAIClient("", failingFetch)
    );

    render(<App services={services} />);
    await user.click(screen.getByRole("button", { name: /^Settings$/i }));

    expect(
      await screen.findByText(/Local AI Gateway Offline/i)
    ).toBeInTheDocument();
  });
});
