// @vitest-environment node
import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  ProductionBuildEngine,
  validateProjectForBuild,
} from "../../gateway/build/productionBuildEngine";
import { exportProjectToZip } from "../../gateway/export/projectExporter";
import {
  createZipBuffer,
  extractZipSafely,
  readZipBuffer,
  validateZipEntryPath,
  ZipSecurityError,
} from "../../gateway/export/zipArchive";
import { ProjectService } from "../core/projects/projectService";
import { MemoryStorageAdapter } from "../core/storage/memoryAdapter";

async function getFullstackFiles(name: string) {
  const svc = new ProjectService(new MemoryStorageAdapter());
  const proj = await svc.createProject({ name, templateId: "fullstack-app" });
  return proj.files.map((f) => ({ path: f.path, content: f.content }));
}

const engine = new ProductionBuildEngine();

afterAll(() => {
  engine.disposeAll();
});

describe("Phase 7.1 — Production Build Engine", () => {
  it("builds a full-stack React + Node project with real frontend and backend artifacts outside workspace", async () => {
    const files = await getFullstackFiles("Fullstack Build Demo");
    const result = await engine.runBuild({
      projectId: "proj-fs-build-1",
      projectName: "Fullstack Build Demo",
      files,
      config: { target: "fullstack", minify: true, sourcemap: true },
    });

    expect(result.state).toBe("succeeded");
    expect(result.exitCode).toBe(0);
    expect(result.artifactDir).toBeTruthy();
    expect(existsSync(result.artifactDir!)).toBe(true);
    expect(
      result.artifacts.some((a) => a.relativePath === "frontend/index.html")
    ).toBe(true);
    expect(
      result.artifacts.some((a) => a.relativePath === "frontend/assets/app.js")
    ).toBe(true);
    expect(
      result.artifacts.some((a) => a.relativePath === "backend/server.mjs")
    ).toBe(true);
    expect(result.totalArtifactBytes).toBeGreaterThan(1000);

    const history = engine.getHistory("proj-fs-build-1");
    expect(history.history.length).toBeGreaterThanOrEqual(1);
    expect(history.history[0]?.buildId).toBe(result.buildId);
  }, 30_000);

  it("supports independent backend-only production build on full-stack projects", async () => {
    const files = await getFullstackFiles("Backend Only");
    const result = await engine.runBuild({
      projectId: "proj-be-only",
      projectName: "Backend Only",
      files,
      config: { target: "backend" },
    });

    expect(result.state).toBe("succeeded");
    expect(result.artifacts.every((a) => a.target === "backend")).toBe(true);
    expect(
      result.artifacts.some((a) => a.relativePath === "backend/server.mjs")
    ).toBe(true);
  }, 30_000);

  it("rejects malformed package.json and unsupported project configurations cleanly", async () => {
    const validation = validateProjectForBuild(
      [
        { path: "index.html", content: "<html><body>Hi</body></html>" },
        { path: "package.json", content: "{ invalid json" },
      ],
      "frontend"
    );
    expect(validation.valid).toBe(false);
    expect(validation.issues.some((i) => i.includes("Malformed package.json"))).toBe(
      true
    );

    const failed = await engine.runBuild({
      projectId: "proj-invalid-pkg",
      projectName: "Bad Pkg",
      files: [
        { path: "index.html", content: "<html><body>Hi</body></html>" },
        { path: "package.json", content: "{ invalid json" },
      ],
      config: { target: "frontend" },
    });
    expect(failed.state).toBe("failed");
    expect(failed.artifactDir).toBeNull();
    expect(failed.diagnostics.length).toBeGreaterThan(0);
  });

  it("captures real compiler diagnostics and cleans up artifact directory on build failure", async () => {
    const files = (await getFullstackFiles("Broken Syntax")).map((f) =>
      f.path === "backend/src/server.ts"
        ? { path: f.path, content: "export const broken = (((" }
        : f
    );

    const result = await engine.runBuild({
      projectId: "proj-broken-ts",
      projectName: "Broken Syntax",
      files,
      config: { target: "backend" },
    });

    expect(result.state).toBe("failed");
    expect(result.exitCode).not.toBe(0);
    expect(result.artifactDir).toBeNull();
    expect(result.diagnostics.some((d) => d.severity === "error")).toBe(true);
    expect(result.errorSummary).toBeTruthy();
  }, 30_000);
});

describe("Phase 7.2 — Portable Project ZIP Export & Security", () => {
  it("generates a valid ZIP, includes source & .env.example, excludes .env & .nova-data, and verifies manifest", async () => {
    const baseFiles = await getFullstackFiles("Portable Demo");
    const filesWithSecrets = [
      ...baseFiles,
      { path: ".env", content: "SESSION_SECRET=super-secret-do-not-export\nOPENAI_API_KEY=sk-123456789012345678901234" },
      { path: ".env.local", content: "DATABASE_URL=postgresql://admin:pass@db.internal:5432/prod" },
      { path: ".nova-data/app.sqlite", content: "binary-db-content" },
      { path: "node_modules/evil/index.js", content: "module.exports = 1;" },
      { path: "certs/server.key", content: "PRIVATE" },
      { path: "../escape.txt", content: "traversal" },
    ];

    const res = await exportProjectToZip({
      projectId: "proj-export-1",
      projectName: "Portable Demo",
      files: filesWithSecrets,
      options: {
        includeDocker: true,
        includeCiWorkflow: true,
        databaseEngine: "postgresql",
      },
    });

    expect(res.report.manifestValid).toBe(true);
    expect(res.report.includedFiles).toContain(".env.example");
    expect(res.report.includedFiles).toContain("Dockerfile");
    expect(res.report.includedFiles).toContain("docker-compose.yml");
    expect(res.report.includedFiles).toContain(".github/workflows/ci.yml");
    expect(res.report.includedFiles).toContain("scripts/start-exported.mjs");
    expect(res.report.includedFiles).not.toContain(".env");
    expect(res.report.includedFiles).not.toContain(".env.local");
    expect(res.report.includedFiles).not.toContain(".nova-data/app.sqlite");
    expect(res.report.includedFiles).not.toContain("node_modules/evil/index.js");
    expect(res.report.includedFiles).not.toContain("certs/server.key");
    expect(res.report.excludedFiles.length).toBeGreaterThanOrEqual(6);

    const zipBuf = Buffer.from(res.archiveBase64, "base64");
    const entries = readZipBuffer(zipBuf);
    const paths = entries.map((e) => e.path);
    expect(paths).toContain("nova-export-manifest.json");
    expect(paths).toContain(".env.example");
    expect(paths).not.toContain(".env");
  });

  it("blocks ZIP path traversal and refuses overwriting symlinks during extraction", () => {
    expect(() => validateZipEntryPath("../outside.txt")).toThrow(ZipSecurityError);
    expect(() => validateZipEntryPath("/etc/passwd")).toThrow(ZipSecurityError);
    expect(() => validateZipEntryPath("C:\\windows\\system32")).toThrow(
      ZipSecurityError
    );

    // Symlink target check during safe extraction
    const extractDir = path.join(tmpdir(), `nova-zip-sym-${Date.now()}`);
    const targetFile = path.join(tmpdir(), `nova-zip-target-${Date.now()}.txt`);
    mkdirSync(extractDir, { recursive: true });
    writeFileSync(targetFile, "original");
    symlinkSync(targetFile, path.join(extractDir, "link.txt"));

    const zip = createZipBuffer([{ path: "link.txt", data: "overwrite-attempt" }]);
    try {
      expect(() => extractZipSafely(zip, extractDir)).toThrow(ZipSecurityError);
    } finally {
      rmSync(extractDir, { recursive: true, force: true });
      rmSync(targetFile, { force: true });
    }
  });

  it("handles large projects (150+ files) cleanly in ZIP export", async () => {
    const files = Array.from({ length: 160 }, (_, i) => ({
      path: `src/generated/module_${i}.ts`,
      content: `export const value${i} = ${i};\n`.repeat(20),
    }));
    files.push({ path: "index.html", content: "<!doctype html><html><body>OK</body></html>" });

    const res = await exportProjectToZip({
      projectId: "proj-large",
      projectName: "Large Project",
      files,
    });

    expect(res.report.manifestValid).toBe(true);
    expect(res.report.includedFiles.length).toBeGreaterThanOrEqual(161);
  });
});
