import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { GatewayAIClient } from "../core/ai/gatewayClient";
import { MemoryStorageAdapter } from "../core/storage/memoryAdapter";
import { createAppServices } from "../state/appServices";

function createSseResponse(chunks: string[]): Response {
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
    headers: { "Content-Type": "text/event-stream" },
  });
}

describe("Phase 4 Workspace UI — Tabs, Search, Quick Open, Format & Phase 3 Diff Integration", () => {
  it("supports multi-tab editing, duplicate file, formatting JSON, multi-file search, and Quick Open", async () => {
    const user = userEvent.setup();
    const services = createAppServices(new MemoryStorageAdapter());
    await services.projectService.createProject({
      name: "Editor Studio",
      templateId: "react-web",
    });

    render(<App services={services} />);
    expect(await screen.findByText("Editor Studio")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Open$/i }));

    // src/App.tsx opens by default in a tab
    expect(
      await screen.findByLabelText("Editor for src/App.tsx")
    ).toBeInTheDocument();

    // Open package.json via Quick Open modal
    await user.click(screen.getByRole("button", { name: /Quick Open/i }));
    const quickInput = await screen.findByLabelText("Quick Open file filter");
    await user.type(quickInput, "package.json{enter}");

    const pkgEditor = await screen.findByLabelText("Editor for package.json");
    expect(pkgEditor).toBeInTheDocument();

    // Both tabs should now be present in the tablist
    const tabs = screen.getAllByRole("tab", { name: /App.tsx|package.json/i });
    expect(tabs.length).toBeGreaterThanOrEqual(2);

    // Format minified JSON via the Format button
    fireEvent.change(pkgEditor, {
      target: { value: '{"name":"editor-studio","private":true}' },
    });
    await user.click(screen.getByRole("button", { name: /^Format$/i }));
    expect(await screen.findByText("Formatted")).toBeInTheDocument();
    expect(pkgEditor).toHaveValue(
      '{\n  "name": "editor-studio",\n  "private": true\n}\n'
    );

    // Save formatted package.json
    await user.click(screen.getByRole("button", { name: /Save/i }));

    // Duplicate src/App.tsx from the FileTree
    await user.click(screen.getByRole("button", { name: "Duplicate src/App.tsx" }));
    expect(
      await screen.findByLabelText("Editor for src/App.copy.tsx")
    ).toBeInTheDocument();

    // Switch sidebar to Search, find "editor-studio", and jump to package.json
    await user.click(screen.getByRole("tab", { name: /^Search$/i }));
    const searchInput = await screen.findByLabelText("Search across project files");
    await user.type(searchInput, "editor-studio");
    expect(await screen.findByText(/1 match in 1 file/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /:2/i }));
    expect(
      await screen.findByLabelText("Editor for package.json")
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Editor status bar")).toHaveTextContent("Ln 2, Col 1");
  });

  it("integrates Phase 3 staged badges, in-workspace Diff Viewer, stale draft purge on apply, and historical diff inspection", async () => {
    const user = userEvent.setup();

    const planJson = JSON.stringify({
      summary: "Update App.tsx and add Hero.tsx",
      architectureNotes: ["Clean hero banner"],
      operations: [
        {
          action: "update",
          path: "src/App.tsx",
          content: "export function App() { return <main>AI Updated</main>; }",
          rationale: "Show AI updated greeting",
        },
        {
          action: "create",
          path: "src/Hero.tsx",
          content: "export function Hero() { return <section>Hero</section>; }",
          rationale: "Add Hero component",
        },
      ],
    });

    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/api/health")) {
        return new Response(
          JSON.stringify({ ok: true, service: "nova-ai-gateway", version: "0.2.0" }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.endsWith("/api/ai/providers")) {
        return new Response(
          JSON.stringify({
            providers: [
              {
                id: "openai",
                name: "OpenAI",
                kind: "cloud",
                description: "OpenAI",
                defaultModel: "gpt-4.1-mini",
                supportedModels: ["gpt-4.1-mini"],
                requiresCredential: true,
                credentialEnvVar: "OPENAI_API_KEY",
                supportsStreaming: true,
                status: {
                  availability: "ready",
                  configured: true,
                  summary: "Configured",
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.endsWith("/api/ai/stream")) {
        return createSseResponse([
          `event: start\ndata: ${JSON.stringify({ type: "start", providerId: "openai", model: "gpt-4.1-mini" })}\n\n`,
          `event: delta\ndata: ${JSON.stringify({ type: "delta", content: planJson })}\n\n`,
          `event: done\ndata: ${JSON.stringify({ type: "done", content: planJson, providerId: "openai", model: "gpt-4.1-mini" })}\n\n`,
        ]);
      }
      return new Response("Not found", { status: 404 });
    });

    const services = createAppServices(
      new MemoryStorageAdapter(),
      new GatewayAIClient("", mockFetch)
    );
    await services.projectService.createProject({
      name: "Integrated Studio",
      templateId: "react-web",
    });

    render(<App services={services} />);
    expect(await screen.findByText("Integrated Studio")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Open$/i }));

    // Make an unsaved local edit to src/App.tsx to test stale draft purge on apply
    const appEditor = await screen.findByLabelText("Editor for src/App.tsx");
    await user.type(appEditor, "\n// unsaved local draft");

    // Generate AI plan
    await user.type(
      screen.getByLabelText(/Describe Changes or Features/i),
      "Update App and add Hero"
    );
    await user.click(screen.getByRole("button", { name: /Generate Plan/i }));

    expect(
      await screen.findByText("Update App.tsx and add Hero.tsx")
    ).toBeInTheDocument();

    // Pending badges should appear in the FileTree for both staged update and virtual create
    const updateBadge = await screen.findByLabelText(
      "Inspect pending update for src/App.tsx"
    );
    expect(updateBadge).toHaveTextContent("~");
    const createBadge = await screen.findByLabelText(
      "Inspect pending create for src/Hero.tsx"
    );
    expect(createBadge).toHaveTextContent("+");

    // Click pending badge to open the in-workspace Diff Viewer
    await user.click(updateBadge);
    const diffViewer = await screen.findByLabelText("Diff viewer for src/App.tsx");
    expect(diffViewer).toBeInTheDocument();

    // Toggle to Unified diff layout
    await user.click(screen.getByRole("button", { name: /^Unified$/i }));
    expect(within(diffViewer).getByText("<main>AI Updated</main>", { exact: false })).toBeInTheDocument();

    // Apply directly from the Diff Viewer header
    await user.click(screen.getByRole("button", { name: /Apply Plan/i }));

    // Editor should now reflect the AI-applied content (stale local draft purged!)
    await waitFor(async () => {
      const refreshed = await screen.findByLabelText("Editor for src/App.tsx");
      expect(refreshed).toHaveValue(
        "export function App() { return <main>AI Updated</main>; }"
      );
    });

    // Switch to History tab and inspect historical diff in the workspace Diff Viewer
    await user.click(screen.getByRole("tab", { name: /History/i }));
    const historyDiffBtn = await screen.findByRole("button", {
      name: "src/Hero.tsx",
    });
    await user.click(historyDiffBtn);
    expect(
      await screen.findByLabelText("Diff viewer for src/Hero.tsx")
    ).toBeInTheDocument();
  });
});
