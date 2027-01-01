import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { IosSimulatorPreview } from "../components/workspace/IosSimulatorPreview";
import { LivePreviewPanel } from "../components/workspace/LivePreviewPanel";
import { IOSSIM_API_PROTOCOL } from "../core/simulator";
import type { RuntimeCompatibilityReport, RuntimeStatusSnapshot } from "../core/runtime/contracts";

function dispatchFromOrigin(origin: string, data: unknown) {
  const event = new MessageEvent("message", { origin, data });
  window.dispatchEvent(event);
}

describe("IosSimulatorPreview UI & LivePreviewPanel integration", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("toggles into Device Preview (iOS Simulator) mode from LivePreviewPanel", () => {
    const status: RuntimeStatusSnapshot = {
      runtimeId: "rt-1",
      projectId: "proj-1",
      state: "running",
      adapterId: "vite-react",
      previewUrl: "http://127.0.0.1:8787/preview/proj-1",
      previewToken: "tok-1",
      port: 8787,
      pid: 1234,
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      error: null,
      reloadCount: 0,
      lastSyncedAt: null,
    };
    const compatibility: RuntimeCompatibilityReport = {
      supported: true,
      adapterId: "vite-react",
      framework: "React + Vite",
      entryPoint: "index.html",
      issues: [],
      warnings: [],
      requiresInstall: false,
    };

    render(
      <LivePreviewPanel
        status={status}
        compatibility={compatibility}
        gatewayReachable={true}
        viewport="desktop"
        isBusy={false}
        errorDiagnostics={[]}
        onViewportChange={vi.fn()}
        onStart={vi.fn()}
        onStop={vi.fn()}
        onRestart={vi.fn()}
        onBrowserDiagnostic={vi.fn()}
      />
    );

    const toggleBtn = screen.getByRole("button", { name: /Device Preview \(iOS Simulator\)/i });
    fireEvent.click(toggleBtn);

    expect(screen.getByTestId("ios-simulator-preview")).toBeInTheDocument();
    expect(screen.getByText("iOS Simulation (Web Preview)")).toBeInTheDocument();
    expect(screen.getByTestId("omniemu-simulator-iframe")).toBeInTheDocument();
  });

  it("connects over omniemu-iossim-v1, mounts preview URL, rotates, and captures screenshot", async () => {
    const posted: Array<Record<string, unknown>> = [];

    render(
      <IosSimulatorPreview
        previewUrl="http://127.0.0.1:8787/preview/demo"
        runtimeRunning={true}
        gatewayReachable={true}
        projectName="NOVA Demo"
        initialSimulatorUrl="http://localhost:8080"
        requestTimeoutMs={500}
      />
    );

    const iframe = screen.getByTestId("omniemu-simulator-iframe") as HTMLIFrameElement;

    // Attach mock contentWindow.postMessage responder
    Object.defineProperty(iframe, "contentWindow", {
      configurable: true,
      value: {
        postMessage: (msg: Record<string, unknown>) => {
          posted.push(msg);
          if (msg.command === "device.list") {
            dispatchFromOrigin("http://localhost:8080", {
              protocol: IOSSIM_API_PROTOCOL,
              id: msg.id,
              ok: true,
              status: "ok",
              data: [
                {
                  id: "ios-iphone-15-pro",
                  name: "iPhone 15 Pro",
                  profile: {
                    presetId: "iphone-15-pro",
                    modelName: "iPhone 15 Pro",
                    logicalWidthPt: 393,
                    logicalHeightPt: 852,
                    scaleFactor: 3,
                  },
                  lifecycleState: "unlocked",
                  orientation: "portrait",
                },
              ],
            });
          } else if (msg.command === "app.mountPreviewUrl") {
            dispatchFromOrigin("http://localhost:8080", {
              protocol: IOSSIM_API_PROTOCOL,
              id: msg.id,
              ok: true,
              status: "ok",
              data: {
                manifest: {
                  bundleId: "com.omniemu.preview-127-0-0-1",
                  displayName: msg.displayName,
                  version: "1.0.0",
                  entry: { kind: "preview-url", url: msg.url },
                },
              },
            });
          } else if (msg.command === "device.setOrientation") {
            dispatchFromOrigin("http://localhost:8080", {
              protocol: IOSSIM_API_PROTOCOL,
              id: msg.id,
              ok: true,
              status: "ok",
              data: { id: msg.deviceId, orientation: msg.orientation },
            });
          } else if (msg.command === "display.screenshot") {
            dispatchFromOrigin("http://localhost:8080", {
              protocol: IOSSIM_API_PROTOCOL,
              id: msg.id,
              ok: true,
              status: "ok",
              data: {
                id: "cap-1",
                capturedAt: Date.now(),
                dataUrl: "data:image/png;base64,iVBORw0KGgo=",
                label: msg.label,
              },
            });
          }
        },
      },
    });

    fireEvent.load(iframe);

    await waitFor(() => {
      expect(screen.getByTestId("iossim-connection-status")).toHaveTextContent("Connected");
    });

    // Auto-mounted NOVA's preview URL
    await waitFor(() => {
      expect(posted.some((m) => m.command === "app.mountPreviewUrl")).toBe(true);
    });

    // Rotate
    fireEvent.click(screen.getByRole("button", { name: /Rotate/i }));
    await waitFor(() => {
      expect(
        posted.some(
          (m) => m.command === "device.setOrientation" && m.orientation === "landscape-left"
        )
      ).toBe(true);
    });

    // Screenshot
    fireEvent.click(screen.getByRole("button", { name: /Screenshot/i }));
    await waitFor(() => {
      expect(screen.getByTestId("iossim-screenshots-strip")).toBeInTheDocument();
    });
  });

  it("shows honest Unreachable state when OmniEmu does not respond", async () => {
    render(
      <IosSimulatorPreview
        previewUrl="http://127.0.0.1:8787/"
        runtimeRunning={true}
        gatewayReachable={true}
        initialSimulatorUrl="http://localhost:8080"
        requestTimeoutMs={50}
      />
    );

    const iframe = screen.getByTestId("omniemu-simulator-iframe") as HTMLIFrameElement;
    Object.defineProperty(iframe, "contentWindow", {
      configurable: true,
      value: { postMessage: vi.fn() },
    });

    fireEvent.load(iframe);

    await waitFor(() => {
      expect(screen.getByTestId("iossim-connection-status")).toHaveTextContent("Unreachable");
    });
    expect(screen.getByTestId("iossim-error-banner")).toHaveTextContent("OmniEmu Unreachable");
    expect(screen.getByTestId("iossim-error-banner")).toHaveTextContent("OmniEmu v1.0.0 (OmniEmu PR #9)");
    expect(screen.getByTestId("iossim-error-banner")).toHaveTextContent("omniemu.vercel.app");
    expect(screen.getByTestId("iossim-error-banner")).toHaveTextContent("OmniEmu v1.0.0 (OmniEmu PR #9)");
    expect(screen.getByTestId("iossim-error-banner")).toHaveTextContent("omniemu.vercel.app");
  });

  it("shows Protocol Mismatch when OmniEmu responds with an incompatible protocol", async () => {
    render(
      <IosSimulatorPreview
        previewUrl="http://127.0.0.1:8787/"
        runtimeRunning={true}
        gatewayReachable={true}
        initialSimulatorUrl="http://localhost:8080"
        requestTimeoutMs={200}
      />
    );

    const iframe = screen.getByTestId("omniemu-simulator-iframe") as HTMLIFrameElement;
    Object.defineProperty(iframe, "contentWindow", {
      configurable: true,
      value: {
        postMessage: (msg: Record<string, unknown>) => {
          dispatchFromOrigin("http://localhost:8080", {
            protocol: "omniemu-iossim-v2",
            id: msg.id,
            ok: true,
            data: [],
          });
        },
      },
    });

    fireEvent.load(iframe);

    await waitFor(() => {
      expect(screen.getByTestId("iossim-connection-status")).toHaveTextContent(
        "Protocol Mismatch"
      );
    });
    expect(screen.getByTestId("iossim-error-banner")).toHaveTextContent(
      "Protocol Version Mismatch"
    );
  });

  it("warns and blocks mounting a preview URL outside the OmniEmu allowlist", async () => {
    render(
      <IosSimulatorPreview
        previewUrl={null}
        runtimeRunning={false}
        gatewayReachable={true}
        initialSimulatorUrl="http://localhost:8080"
        requestTimeoutMs={200}
      />
    );

    const appUrlInput = screen.getByLabelText("Preview URL to mount");
    fireEvent.change(appUrlInput, { target: { value: "https://evil.example.org/app" } });

    expect(screen.getByTestId("iossim-allowlist-warning")).toHaveTextContent(
      "outside the OmniEmu allowlist"
    );

    fireEvent.click(screen.getByRole("button", { name: /Mount Preview/i }));
    expect(screen.getByTestId("iossim-error-banner")).toHaveTextContent(
      "Preview URL Outside Allowlist"
    );
  });
});
