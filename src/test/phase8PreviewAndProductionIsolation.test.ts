// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ProductionBuildEngine } from "../../gateway/build/productionBuildEngine.js";
import { exportProjectToZip } from "../../gateway/export/projectExporter.js";
import { extractZipSafely } from "../../gateway/export/zipArchive.js";
import { ProjectService } from "../core/projects/projectService.js";
import { MemoryStorageAdapter } from "../core/storage/memoryAdapter.js";
import { computeContentHash } from "../core/visual-editor/sanitizers.js";
import { planVisualEdit } from "../core/visual-editor/sourceEditEngine.js";

describe("Phase 8 — Production Isolation & Filesystem Integration", () => {
  it("never leaks data-nova-source or visual bridge into production builds or portable ZIP exports", async () => {
    const svc = new ProjectService(new MemoryStorageAdapter());
    const proj = await svc.createProject({
      name: "Visual Isolation App",
      templateId: "react-web",
    });
    const files = proj.files.map((f) => ({ path: f.path, content: f.content }));

    const buildEngine = new ProductionBuildEngine();
    try {
      const record = await buildEngine.runBuild({
        projectId: "proj-iso-1",
        projectName: "Visual Isolation App",
        files,
        config: {
          target: "frontend",
          minify: true,
          sourcemap: false,
        },
      });
      expect(record.state).toBe("succeeded");
      expect(record.artifactDir).toBeTruthy();

      for (const art of record.artifacts) {
        if (art.relativePath.endsWith(".js") || art.relativePath.endsWith(".html")) {
          const text = readFileSync(path.join(record.artifactDir!, art.relativePath), "utf8");
          expect(text).not.toContain("data-nova-source");
          expect(text).not.toContain("data-nova-visual-bridge");
          expect(text).not.toContain("nova:visual-ready");
        }
      }
    } finally {
      buildEngine.disposeAll();
    }

    const exported = await exportProjectToZip({
      projectId: "proj-iso-1",
      projectName: "Visual Isolation App",
      files,
      options: {
        includeDocker: false,
        includeCiWorkflow: false,
      },
    });

    const extractDir = mkdtempSync(path.join(tmpdir(), "nova-p8-iso-"));
    try {
      const zipBuf = Buffer.from(exported.archiveBase64, "base64");
      const extracted = extractZipSafely(zipBuf, extractDir);
      for (const rel of extracted) {
        if (rel.endsWith(".html") || rel.endsWith(".js") || rel.endsWith(".tsx")) {
          const content = readFileSync(path.join(extractDir, rel), "utf8");
          expect(content).not.toContain("data-nova-source");
          expect(content).not.toContain("data-nova-visual-bridge");
        }
      }
    } finally {
      rmSync(extractDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("integrates visual edits cleanly with ProjectService persistence and detects subsequent AI/code edits", async () => {
    const storage = new MemoryStorageAdapter();
    const projectService = new ProjectService(storage);
    const project = await projectService.createProject({
      name: "Visual Persist Demo",
      description: "Test",
      templateId: "react-web",
    });

    const appFile = project.files.find((f) => f.path === "src/App.tsx");
    expect(appFile).toBeTruthy();

    const lines = appFile!.content.split("\n");
    const h1LineIdx = lines.findIndex((l) => l.includes("<h1"));
    expect(h1LineIdx).toBeGreaterThan(-1);
    const h1Col = lines[h1LineIdx]!.indexOf("<h1") + 1;
    const locator = `src/App.tsx:${h1LineIdx + 1}:${h1Col}`;
    const initialHash = computeContentHash(appFile!.content);

    const planRes = planVisualEdit({
      locatorRaw: locator,
      expectedTagName: "h1",
      operation: { kind: "setStyle", property: "padding", value: "16px" },
      files: project.files,
      expectedFileHash: initialHash,
    });
    expect(planRes.ok).toBe(true);
    if (!planRes.ok) return;

    const updated = await projectService.updateFile(
      project.id,
      planRes.plan.filePath,
      planRes.plan.updatedContent
    );
    const persisted = updated.files.find((f) => f.path === "src/App.tsx");
    expect(persisted?.content).toContain('padding: "16px"');

    // Simulate an AI/code edit using the stale initialHash -> must report conflict
    const stalePlan = planVisualEdit({
      locatorRaw: locator,
      expectedTagName: "h1",
      operation: { kind: "setStyle", property: "margin", value: "8px" },
      files: updated.files,
      expectedFileHash: initialHash,
    });
    expect(stalePlan.ok).toBe(false);
    if (!stalePlan.ok) {
      expect(stalePlan.status).toBe("conflict");
    }
  });
});
