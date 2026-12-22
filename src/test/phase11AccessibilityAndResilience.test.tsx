import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { ConfirmDialog } from "../components/common/ConfirmDialog";
import { ErrorBanner } from "../components/common/ErrorBanner";
import { BuildDeployPanel } from "../components/workspace/BuildDeployPanel";
import { LivePreviewPanel } from "../components/workspace/LivePreviewPanel";
import {
  classifyOperationalFailure,
  clearDraftBuffer,
  completeActiveTask,
  getInterruptedTasks,
  listDraftBuffers,
  recordActiveTask,
  saveDraftBuffer,
} from "../core/resilience/taskJournal";
import { detectProjectRuntime } from "../core/runtime/compatibility";
import { createIdleRuntimeStatus } from "../core/runtime/contracts";
import {
  validateAndRepairProjectRecord,
  validateAndRepairSettingsRecord,
} from "../core/storage/resilience";
import { MemoryStorageAdapter } from "../core/storage/memoryAdapter";
import { createAppServices } from "../state/appServices";

describe("Phase 11 — Accessibility & Operational Resilience", () => {
  it("provides skip-to-main-content link, <main> landmark, and aria-current navigation", () => {
    const services = createAppServices(new MemoryStorageAdapter());
    render(<App services={services} />);

    const skip = screen.getByRole("link", { name: /skip to main content/i });
    expect(skip).toHaveAttribute("href", "#main-content");
    expect(document.getElementById("main-content")).toBeInTheDocument();
    expect(screen.getByRole("main")).toBeInTheDocument();

    const projectsBtn = screen.getByRole("button", { name: /projects/i });
    expect(projectsBtn).toHaveAttribute("aria-current", "page");
  });

  it("announces errors assertively and supports Escape-to-close + aria-describedby on ConfirmDialog", () => {
    const onDismiss = vi.fn();
    render(<ErrorBanner message="Deployment failed" onDismiss={onDismiss} />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveAttribute("aria-live", "assertive");
    fireEvent.click(screen.getByRole("button", { name: /dismiss error/i }));
    expect(onDismiss).toHaveBeenCalledOnce();

    const onCancel = vi.fn();
    render(
      <ConfirmDialog
        open={true}
        title="Delete Project"
        description="This action cannot be undone."
        onConfirm={vi.fn()}
        onCancel={onCancel}
      />
    );
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAttribute("aria-describedby", "confirm-dialog-description");

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("renders truthful sandbox runtime posture in LivePreviewPanel and lifecycle controls in BuildDeployPanel", () => {
    render(
      <LivePreviewPanel
        projectId="proj-ui"
        status={createIdleRuntimeStatus("proj-ui")}
        compatibility={detectProjectRuntime([{ path: "index.html", content: "<h1>Hi</h1>" }])}
        gatewayReachable={false}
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

    expect(screen.getByTestId("sandbox-runtime-bar")).toBeInTheDocument();
    expect(screen.getByLabelText("Sandbox runtime backend")).toBeInTheDocument();
    expect(
      screen.getByText(/Local Process \(Not Container-Isolated\)/i)
    ).toBeInTheDocument();

    render(
      <BuildDeployPanel
        mode="deploy"
        projectId="proj-ui"
        projectName="Demo"
        files={[{ path: "index.html", content: "<h1>Hi</h1>" }]}
        compatibility={detectProjectRuntime([{ path: "index.html", content: "<h1>Hi</h1>" }])}
        gatewayReachable={false}
        onRequestAiPrompt={vi.fn()}
      />
    );

    const envSelect = screen.getByLabelText("Deployment environment");
    expect(envSelect).toBeInTheDocument();
    expect(screen.getByText("development")).toBeInTheDocument();
    expect(screen.getByText("staging")).toBeInTheDocument();
    expect(screen.getByText("production")).toBeInTheDocument();
    expect(screen.getByLabelText("App secret key")).toBeInTheDocument();
    expect(screen.getByLabelText("Gateway secret reference name")).toBeInTheDocument();
  });

  it("repairs corrupted IndexedDB project and settings records without losing recoverable files", () => {
    const repairedProj = validateAndRepairProjectRecord({
      id: "proj-corrupt",
      name: "",
      files: [
        { path: "src/App.tsx", content: "export default 1;" },
        { broken: true },
      ],
    });
    expect(repairedProj).not.toBeNull();
    expect(repairedProj?.repaired).toBe(true);
    expect(repairedProj?.value.name).toMatch(/Recovered Project/i);
    expect(repairedProj?.value.files).toHaveLength(1);
    expect(repairedProj?.value.files[0]?.path).toBe("src/App.tsx");

    expect(validateAndRepairProjectRecord({ noId: true })).toBeNull();

    const repairedSettings = validateAndRepairSettingsRecord("corrupted-string");
    expect(repairedSettings.repaired).toBe(true);
    expect(repairedSettings.value.defaultAIProviderId).toBe("openai");
  });

  it("tracks interrupted tasks across sessions, preserves unsaved drafts, and classifies operational failures", () => {
    const map = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
      clear: () => map.clear(),
      key: () => null,
      length: 0,
    } as unknown as Storage;

    recordActiveTask(
      {
        taskId: "t1",
        kind: "ai-generation",
        projectId: "p-res",
        label: "Generating landing page",
        sessionId: "old-session",
      },
      fakeStorage
    );
    expect(getInterruptedTasks("p-res", "new-session", fakeStorage)).toHaveLength(1);
    completeActiveTask("t1", fakeStorage);
    expect(getInterruptedTasks("p-res", "new-session", fakeStorage)).toHaveLength(0);

    saveDraftBuffer("p-res", "src/App.tsx", "unsaved edits", fakeStorage);
    expect(listDraftBuffers("p-res", fakeStorage)).toHaveLength(1);
    clearDraftBuffer("p-res", "src/App.tsx", fakeStorage);
    expect(listDraftBuffers("p-res", fakeStorage)).toHaveLength(0);

    expect(classifyOperationalFailure(new Error("Docker daemon unreachable")).category).toBe(
      "sandbox_unavailable"
    );
    expect(classifyOperationalFailure(new Error("Request timed out")).category).toBe(
      "provider_timeout"
    );
    expect(classifyOperationalFailure(new Error("Failed to fetch")).category).toBe(
      "network_disconnect"
    );
    expect(classifyOperationalFailure(new Error("SQLite migration error"), "migration").category).toBe(
      "migration_failure"
    );
  });
});
