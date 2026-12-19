import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { App } from "../App";
import type {
  AICompletionRequest,
  AIProviderCapabilityReport,
  NovaStreamEvent,
} from "../core/ai/contracts";
import type { GatewayAIClient } from "../core/ai/gatewayClient";
import type {
  RuntimeStatusPayload,
  RuntimeStatusSnapshot,
} from "../core/runtime/contracts";
import type { RuntimeClient } from "../core/runtime/runtimeClient";
import { MemoryStorageAdapter } from "../core/storage/memoryAdapter";
import { createAppServices } from "../state/appServices";

function makeMockGatewayClient(planPayload: object): GatewayAIClient {
  const readyProvider: AIProviderCapabilityReport = {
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
      summary: "Configured in local gateway",
    },
  };

  return {
    checkHealth: vi.fn().mockResolvedValue({
      online: true,
      service: "nova-builder-ai-gateway",
      version: "0.5.0",
    }),
    discoverProviders: vi.fn().mockResolvedValue([readyProvider]),
    testConnection: vi.fn(),
    generate: vi.fn(),
    stream: vi.fn(
      async (
        _req: AICompletionRequest,
        onEvent: (event: NovaStreamEvent) => void
      ) => {
        const json = JSON.stringify(planPayload);
        onEvent({
          type: "start",
          providerId: "openai",
          model: "gpt-4.1",
          startedAt: new Date().toISOString(),
        });
        onEvent({ type: "delta", providerId: "openai", content: json });
        onEvent({
          type: "done",
          providerId: "openai",
          model: "gpt-4.1",
          content: json,
          latencyMs: 12,
        });
      }
    ),
  } as unknown as GatewayAIClient;
}

function makeMockRuntimeClient() {
  const runningStatus: RuntimeStatusSnapshot = {
    runtimeId: "rt-ui-1",
    projectId: "p-ui",
    adapterId: "vite-react",
    state: "running",
    previewUrl: "http://127.0.0.1:45999/",
    previewToken: "tok-123",
    port: 45999,
    pid: 12345,
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    error: null,
    reloadCount: 0,
    lastSyncedAt: null,
  };

  const samplePayload: RuntimeStatusPayload = {
    status: runningStatus,
    logs: [
      {
        id: "log-1",
        timestamp: new Date().toISOString(),
        stream: "system",
        message: "Preview server running at http://127.0.0.1:45999/",
      },
    ],
    diagnostics: [
      {
        id: "diag-1",
        timestamp: new Date().toISOString(),
        severity: "error",
        category: "typescript",
        message: "Unexpected token in src/App.tsx",
        projectId: "p-ui",
        runtimeId: "rt-ui-1",
        filePath: "src/App.tsx",
        line: 3,
        column: 5,
        source: "compiler",
      },
    ],
    capabilities: [],
  };

  const syncFiles = vi.fn().mockResolvedValue({
    synced: true,
    reloaded: true,
    status: { ...runningStatus, reloadCount: 1 },
  });

  const client = {
    getStatus: vi.fn().mockResolvedValue({
      status: { ...runningStatus, state: "idle", previewUrl: null, port: null, pid: null },
      logs: [],
      diagnostics: [],
      capabilities: [],
    }),
    start: vi.fn().mockResolvedValue(samplePayload),
    stop: vi.fn().mockResolvedValue({
      ...samplePayload,
      status: { ...runningStatus, state: "stopped", previewUrl: null, port: null, pid: null },
    }),
    restart: vi.fn().mockResolvedValue(samplePayload),
    syncFiles,
    reportBrowserDiagnostic: vi.fn().mockResolvedValue(undefined),
    clearDiagnostics: vi.fn().mockResolvedValue({
      ...samplePayload,
      logs: [],
      diagnostics: [],
    }),
    cleanupProject: vi.fn().mockResolvedValue(undefined),
    subscribeEvents: vi.fn().mockResolvedValue(undefined),
  } as unknown as RuntimeClient;

  return { client, syncFiles };
}

describe("Phase 5 Workspace UI — Live Preview, Diagnostics, Reload & AI Repair", () => {
  it("runs project preview, switches viewports, displays diagnostics, sends errors to AI Builder, and syncs applied repair", async () => {
    const user = userEvent.setup();
    const storage = new MemoryStorageAdapter();
    const gatewayClient = makeMockGatewayClient({
      summary: "Fix syntax error in App.tsx",
      operations: [
        {
          action: "update",
          path: "src/App.tsx",
          content: "export function App() {\n  return <h1>Repaired App</h1>;\n}\n",
          rationale: "Fixed broken JSX syntax",
        },
      ],
    });
    const { client: runtimeClient, syncFiles } = makeMockRuntimeClient();
    const services = createAppServices(storage, gatewayClient, runtimeClient);

    await services.projectService.createProject({
      name: "Live Preview App",
      templateId: "react-web",
    });

    render(<App services={services} />);

    // Open project
    const openBtn = await screen.findByRole("button", { name: /^open$/i });
    await user.click(openBtn);

    // Wait for Run button to be enabled once gateway health resolves
    const runBtn = await screen.findByRole("button", { name: /^run$/i });
    await waitFor(() => expect(runBtn).not.toBeDisabled());
    await user.click(runBtn);

    // Live Preview iframe renders with validated loopback URL
    const iframe = await screen.findByTitle("NOVA Live Application Preview");
    expect(iframe).toHaveAttribute("src", "http://127.0.0.1:45999/");

    // Switch viewport to Mobile
    await user.click(screen.getByRole("button", { name: /mobile/i }));
    expect(screen.getByTestId("preview-viewport-frame")).toHaveAttribute(
      "data-viewport",
      "mobile"
    );

    // Open Console & Diagnostics
    await user.click(screen.getByRole("button", { name: /console/i }));
    expect(
      await screen.findByText(/Unexpected token in src\/App\.tsx/i)
    ).toBeInTheDocument();

    // Click Fix with AI -> switches right pane to AI Builder with repair prompt pre-filled
    await user.click(screen.getByRole("button", { name: /fix with ai/i }));
    const promptInput = (await screen.findByLabelText(/describe changes or features/i)) as HTMLTextAreaElement;
    expect((promptInput as HTMLTextAreaElement).value).toContain(
      "Unexpected token in src/App.tsx"
    );
    expect(
      screen.getByText(/Runtime diagnostics loaded for AI repair/i)
    ).toBeInTheDocument();

    // Generate plan -> review -> explicitly Apply (never auto-applied!)
    await user.click(screen.getByRole("button", { name: /generate plan/i }));
    const applyBtn = await screen.findByRole("button", { name: /apply/i });
    await user.click(applyBtn);

    // Applying AI repair triggers runtimeClient.syncFiles for live reload
    await waitFor(() => {
      expect(syncFiles).toHaveBeenCalled();
    });

    // Stop runtime works cleanly
    await user.click(screen.getByRole("button", { name: /^stop$/i }));
    await waitFor(() => {
      expect(screen.getByTestId("runtime-status-badge")).toHaveTextContent(
        /stopped/i
      );
    });
  });
});
