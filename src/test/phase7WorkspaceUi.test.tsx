import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { BuildDeployPanel } from "../components/workspace/BuildDeployPanel";
import type { RuntimeCompatibilityReport } from "../core/runtime/contracts";

const mockCompat: RuntimeCompatibilityReport = {
  supported: true,
  adapterId: "fullstack-react-node",
  framework: "React + Node.js Full-Stack",
  entryPoint: "frontend/index.html",
  issues: [],
  warnings: [],
  requiresInstall: false,
  hasFrontend: true,
  hasBackend: true,
};

describe("Phase 7 Workspace UI — Build, Export & Deploy Panel", () => {
  it("renders Production Build & Portable ZIP Export controls and triggers AI readiness audit", async () => {
    const user = userEvent.setup();
    const onPrompt = vi.fn();

    render(
      <BuildDeployPanel
        mode="build"
        projectId="proj-ui-1"
        projectName="My Fullstack App"
        files={[]}
        compatibility={mockCompat}
        gatewayReachable={false}
        onRequestAiPrompt={onPrompt}
      />
    );

    expect(screen.getByTestId("build-export-panel")).toBeInTheDocument();
    expect(screen.getByLabelText("Build target")).toHaveValue("fullstack");
    expect(screen.getByText("Run Production Build")).toBeDisabled();
    expect(screen.getByText("Export Portable ZIP")).toBeDisabled();

    await user.click(screen.getByText("AI Readiness Audit"));
    expect(onPrompt).toHaveBeenCalledTimes(1);
    expect(onPrompt.mock.calls[0]?.[0]).toContain("production readiness");
  });

  it("renders Deployment Providers view with honest offline state and no fake deployments", () => {
    render(
      <BuildDeployPanel
        mode="deploy"
        projectId="proj-ui-1"
        projectName="My Fullstack App"
        files={[]}
        compatibility={mockCompat}
        gatewayReachable={false}
        onRequestAiPrompt={vi.fn()}
      />
    );

    expect(screen.getByTestId("deploy-panel")).toBeInTheDocument();
    expect(screen.getByLabelText("Deployment provider")).toHaveValue(
      "docker-compose"
    );
    expect(screen.getByText("Prepare Config / Manifest")).toBeDisabled();
  });
});
