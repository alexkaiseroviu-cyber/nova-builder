import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { App } from "../App";
import { MemoryStorageAdapter } from "../core/storage/memoryAdapter";
import { createAppServices } from "../state/appServices";

describe("NOVA BUILDER UI flows", () => {
  it("creates, opens, edits/saves a file, renames, configures settings, and deletes a project with confirmation", async () => {
    const user = userEvent.setup();
    const services = createAppServices(new MemoryStorageAdapter());

    render(<App services={services} />);

    // Empty state on dashboard
    expect(await screen.findByText(/No projects yet/i)).toBeInTheDocument();

    // Create a project via modal
    await user.click(screen.getByRole("button", { name: /New Project/i }));
    await user.type(screen.getByLabelText(/Project Name/i), "Nova Demo App");
    await user.type(
      screen.getByLabelText(/Description/i),
      "Testing full Phase 1 workflow"
    );
    await user.click(screen.getByRole("button", { name: /^Create Project$/i }));

    // Should land in Workspace with starter files
    expect(
      await screen.findByRole("heading", { name: "Nova Demo App" })
    ).toBeInTheDocument();
    expect(screen.getAllByText("package.json").length).toBeGreaterThanOrEqual(1);

    // Create a new file and edit + save it
    await user.click(screen.getByRole("button", { name: /New file/i }));
    await user.type(
      screen.getByLabelText(/New file path/i),
      "src/hello.ts{enter}"
    );
    const editor = await screen.findByLabelText("Editor for src/hello.ts");
    await user.type(editor, "export const greeting = 'hello';");
    await user.click(screen.getByRole("button", { name: /Save/i }));

    await waitFor(async () => {
      const stored = await services.projectService.listProjects();
      const file = stored[0]?.files.find((f) => f.path === "src/hello.ts");
      expect(file?.content).toBe("export const greeting = 'hello';");
    });

    // Navigate to Settings and persist default provider
    await user.click(screen.getByRole("button", { name: /^Settings$/i }));
    expect(
      await screen.findByRole("heading", { name: /Platform Settings/i })
    ).toBeInTheDocument();
    await user.selectOptions(
      screen.getByLabelText(/Default AI Provider/i),
      "anthropic"
    );
    await user.click(screen.getByRole("button", { name: /Save Settings/i }));
    expect(await screen.findByText(/Settings saved/i)).toBeInTheDocument();

    // Return to Dashboard, rename, then delete with confirmation
    await user.click(screen.getByRole("button", { name: /^Projects$/i }));
    expect(await screen.findByText("Nova Demo App")).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Rename Nova Demo App" })
    );
    const renameInput = screen.getByLabelText(/New Name/i);
    await user.clear(renameInput);
    await user.type(renameInput, "Nova Renamed App");
    await user.click(screen.getByRole("button", { name: /Save Name/i }));
    expect(await screen.findByText("Nova Renamed App")).toBeInTheDocument();

    // Search filter works
    const searchInput = screen.getByLabelText(/Search projects/i);
    await user.type(searchInput, "NoSuchProject");
    expect(
      screen.getByText(/No projects match your current search/i)
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Clear filters/i }));
    expect(screen.getByText("Nova Renamed App")).toBeInTheDocument();

    // Delete with confirmation dialog
    await user.click(
      screen.getByRole("button", { name: "Delete Nova Renamed App" })
    );
    expect(
      screen.getByRole("heading", { name: /Delete Project/i })
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: /^Delete Project$/i })
    );
    expect(await screen.findByText(/No projects yet/i)).toBeInTheDocument();
  });

  it("displays an error banner when storage fails to load", async () => {
    const failingStorage = new MemoryStorageAdapter();
    failingStorage.listProjects = async () => {
      throw new Error("Simulated storage read failure");
    };
    const services = createAppServices(failingStorage);

    render(<App services={services} />);

    expect(
      await screen.findByText(/Simulated storage read failure/i)
    ).toBeInTheDocument();
  });
});
