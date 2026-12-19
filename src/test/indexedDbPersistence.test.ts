import { describe, expect, it } from "vitest";
import { ProjectNotFoundError, ProjectService } from "../core/projects/projectService";
import { SettingsService } from "../core/settings/settingsService";
import { IndexedDBStorageAdapter } from "../core/storage/indexedDbAdapter";

function uniqueDbName(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

describe("IndexedDB persistence & project lifecycle", () => {
  it("persists created projects, file edits, renames, and settings across fresh adapter instances", async () => {
    const dbName = uniqueDbName("nova-persist");

    // Session 1: create project, edit file, create file, rename, save settings
    const storage1 = new IndexedDBStorageAdapter(dbName);
    const projects1 = new ProjectService(storage1);
    const settings1 = new SettingsService(storage1);

    const created = await projects1.createProject({
      name: "Alpha App",
      description: "Initial prototype",
      templateId: "react-web",
    });
    expect(created.files.length).toBeGreaterThanOrEqual(4);

    await projects1.updateFile(
      created.id,
      "src/App.tsx",
      "export function App() { return <h1>Persisted!</h1>; }"
    );
    await projects1.createFile(
      created.id,
      "src/helpers.ts",
      "export const VERSION = 1;"
    );
    await projects1.renameProject(created.id, "Alpha Studio");
    await settings1.saveSettings({
      defaultAIProviderId: "ollama-local",
      defaultAIModel: "qwen2.5-coder:14b",
      editorFontSize: 15,
    });
    await storage1.close();

    // Session 2: simulate page reload with brand-new IndexedDBStorageAdapter
    const storage2 = new IndexedDBStorageAdapter(dbName);
    const projects2 = new ProjectService(storage2);
    const settings2 = new SettingsService(storage2);

    const listed = await projects2.listProjects();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.name).toBe("Alpha Studio");

    const reloaded = await projects2.getProject(created.id);
    expect(reloaded).not.toBeNull();
    expect(
      reloaded?.files.find((f) => f.path === "src/App.tsx")?.content
    ).toContain("Persisted!");
    expect(
      reloaded?.files.find((f) => f.path === "src/helpers.ts")?.content
    ).toBe("export const VERSION = 1;");

    const reloadedSettings = await settings2.loadSettings();
    expect(reloadedSettings.defaultAIProviderId).toBe("ollama-local");
    expect(reloadedSettings.defaultAIModel).toBe("qwen2.5-coder:14b");
    expect(reloadedSettings.editorFontSize).toBe(15);

    // Export portable JSON bundle
    const exportedJson = await projects2.exportProjectJSON(created.id);
    const parsed = JSON.parse(exportedJson) as {
      format: string;
      project: { name: string };
    };
    expect(parsed.format).toBe("nova-builder-project");
    expect(parsed.project.name).toBe("Alpha Studio");

    // Rename & delete file, then delete project
    const renamedFileProject = await projects2.renameFile(
      created.id,
      "src/helpers.ts",
      "src/constants.ts"
    );
    expect(
      renamedFileProject.files.some((f) => f.path === "src/constants.ts")
    ).toBe(true);

    const afterDeleteFile = await projects2.deleteFile(
      created.id,
      "src/constants.ts"
    );
    expect(
      afterDeleteFile.files.some((f) => f.path === "src/constants.ts")
    ).toBe(false);

    await projects2.deleteProject(created.id);
    expect(await projects2.listProjects()).toHaveLength(0);
    await expect(projects2.deleteProject(created.id)).rejects.toThrow(
      ProjectNotFoundError
    );

    await storage2.close();
  });
});
