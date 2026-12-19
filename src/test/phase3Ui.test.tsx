import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { GatewayAIClient } from "../core/ai/gatewayClient";
import { MemoryStorageAdapter } from "../core/storage/memoryAdapter";
import { createAppServices } from "../state/appServices";

describe("Phase 3 Workspace UI — Generate, Diff Preview, Apply & Rollback", () => {
  it("generates a plan, previews diffs, applies to FileTree/Editor, and rolls back from History", async () => {
    const user = userEvent.setup();
    const encoder = new TextEncoder();

    const planJson = JSON.stringify({
      summary: "Create src/Banner.tsx component",
      architectureNotes: ["Standalone Banner component"],
      operations: [
        {
          action: "create",
          path: "src/Banner.tsx",
          content: "export function Banner() { return <div>NOVA Live</div>; }",
          rationale: "Reusable banner",
        },
      ],
    });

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
                  notes: "OpenAI",
                },
                status: {
                  providerId: "openai",
                  availability: "ready",
                  credentialConfigured: true,
                  summary: "Credential configured in gateway environment",
                },
              },
            ],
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
                  `event: delta\ndata: ${JSON.stringify({ type: "delta", providerId: "openai", content: planJson })}\n\n`
                )
              );
              controller.enqueue(
                encoder.encode(
                  `event: done\ndata: ${JSON.stringify({ type: "done", providerId: "openai", model: "gpt-4.1", content: planJson, latencyMs: 30 })}\n\n`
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

    const storage = new MemoryStorageAdapter();
    const services = createAppServices(storage, new GatewayAIClient("", mockFetch));
    const created = await services.projectService.createProject({
      name: "Builder Demo",
      templateId: "react-web",
    });

    render(<App services={services} />);

    // Open project into Workspace
    expect(await screen.findByText("Builder Demo")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Open$/i }));
    expect(
      await screen.findByRole("heading", { name: "Builder Demo" })
    ).toBeInTheDocument();

    // Submit prompt in Generate tab
    const promptInput = screen.getByLabelText(/Describe Changes or Features/i);
    await user.type(promptInput, "Add a Banner component");
    await user.click(screen.getByRole("button", { name: /Generate Plan/i }));

    // Verify plan & diff preview appears
    expect(
      await screen.findByText("Create src/Banner.tsx component")
    ).toBeInTheDocument();

    // Apply changes
    await user.click(screen.getByRole("button", { name: /Apply Changes/i }));

    // New file should now be open in editor and listed in FileTree
    expect(
      await screen.findByLabelText("Editor for src/Banner.tsx")
    ).toHaveValue("export function Banner() { return <div>NOVA Live</div>; }");

    // Switch to History tab and roll back
    await user.click(screen.getByRole("tab", { name: /History/i }));
    expect(await screen.findByText("Add a Banner component")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Rollback Changes/i }));
    await user.click(screen.getByRole("button", { name: /Confirm Rollback/i }));

    // Verify rollback status and file removed from storage
    expect(await screen.findByText("rolled_back")).toBeInTheDocument();
    const reloaded = await services.projectService.getProject(created.id);
    expect(reloaded?.files.some((f) => f.path === "src/Banner.tsx")).toBe(false);
  });

  it("shows honest offline gateway guidance in Workspace Generate panel", async () => {
    const user = userEvent.setup();
    const failingFetch = vi.fn<typeof fetch>().mockRejectedValue(new Error("offline"));
    const services = createAppServices(
      new MemoryStorageAdapter(),
      new GatewayAIClient("", failingFetch)
    );
    await services.projectService.createProject({
      name: "Offline Demo",
      templateId: "blank-ts",
    });

    render(<App services={services} />);
    expect(await screen.findByText("Offline Demo")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Open$/i }));

    expect(
      await screen.findByText(/Local AI Gateway Offline/i)
    ).toBeInTheDocument();
  });
});
