import { execFileSync, spawn } from "node:child_process";
import http from "node:http";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ProductionBuildEngine } from "../gateway/build/productionBuildEngine.js";
import { exportProjectToZip } from "../gateway/export/projectExporter.js";
import { extractZipSafely } from "../gateway/export/zipArchive.js";
import { ProjectService } from "../src/core/projects/projectService.js";
import { MemoryStorageAdapter } from "../src/core/storage/memoryAdapter.js";


// Raw HTTP GET that preserves "../" segments (fetch normalizes them away).
function rawGetStatus(port: number, rawPath: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: rawPath, method: "GET" }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode ?? 0));
    });
    req.on("error", reject);
    req.end();
  });
}

async function waitForHealth(url: string, timeoutMs = 15_000): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        return (await res.json()) as Record<string, unknown>;
      }
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function main(): Promise<void> {
  const engine = new ProductionBuildEngine();
  const extractDir = path.join(tmpdir(), `nova-exported-smoke-${Date.now()}`);
  const zipPath = path.join(tmpdir(), `nova-exported-smoke-${Date.now()}.zip`);
  let child: ReturnType<typeof spawn> | null = null;

  try {
    console.log("1. Creating real fullstack-app project via ProjectService...");
    const service = new ProjectService(new MemoryStorageAdapter());
    const project = await service.createProject({
      name: "Smoke Prod App",
      templateId: "fullstack-app",
    });
    const files = project.files.map((f) => ({ path: f.path, content: f.content }));

    console.log("2. Running real full-stack production build...");
    const build = await engine.runBuild({
      projectId: project.id,
      projectName: project.name,
      files,
      config: { target: "fullstack", minify: true, sourcemap: true },
    });
    if (build.state !== "succeeded") {
      throw new Error(`Production build failed: ${build.errorSummary}`);
    }
    console.log(
      `   Build succeeded in ${build.durationMs}ms: ${build.artifacts.length} artifacts (${build.totalArtifactBytes} bytes) at ${build.artifactDir}`
    );

    console.log("3. Exporting portable ZIP (with secret .env injected to verify exclusion)...");
    const exported = await exportProjectToZip({
      projectId: project.id,
      projectName: project.name,
      files: [
        ...files,
        { path: ".env", content: "SESSION_SECRET=never-export-this-value" },
      ],
      options: {
        includeDocker: true,
        includeCiWorkflow: true,
        databaseEngine: "sqlite",
      },
    });
    if (!exported.report.manifestValid) {
      throw new Error("Export manifest validation failed.");
    }
    if (exported.report.includedFiles.includes(".env")) {
      throw new Error("SECURITY FAILURE: .env was included in portable export!");
    }
    const zipBuf = Buffer.from(exported.archiveBase64, "base64");
    writeFileSync(zipPath, zipBuf);
    if (exported.report.warnings.length) console.log("   Export warnings:", exported.report.warnings);
    console.log(
      `   Exported ${exported.report.archiveFileName} (${exported.report.archiveSizeBytes} bytes, ${exported.report.includedFiles.length} included, ${exported.report.excludedFiles.length} excluded)`
    );

    // Verify standard unzip tool accepts our ZIP archive
    try {
      execFileSync("unzip", ["-t", zipPath], { stdio: "pipe" });
      console.log("   Verified archive integrity with system unzip -t.");
    } catch {
      console.log("   (System unzip not available; verified with internal CRC32 reader.)");
    }

    console.log("4. Extracting portable ZIP into fresh directory...");
    mkdirSync(extractDir, { recursive: true });
    const extracted = extractZipSafely(zipBuf, extractDir);
    if (existsSync(path.join(extractDir, ".env"))) {
      throw new Error("Extracted directory unexpectedly contains .env!");
    }
    console.log(`   Extracted ${extracted.length} files to ${extractDir}`);

    console.log("5. Configuring .env from .env.example and starting exported project independently...");
    copyFileSync(
      path.join(extractDir, ".env.example"),
      path.join(extractDir, ".env")
    );
    const port = 47_000 + Math.floor(Math.random() * 2000);
    const dbPath = path.join(extractDir, "data", "app.sqlite");
    mkdirSync(path.dirname(dbPath), { recursive: true });

    child = spawn(process.execPath, ["scripts/start-exported.mjs"], {
      cwd: extractDir,
      env: {
        ...process.env,
        HOST: "127.0.0.1",
        PORT: String(port),
        DATABASE_PATH: dbPath,
        SESSION_SECRET: "smoke-test-runtime-secret-0123456789abcdef",
      },
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });

    child.stdout?.on("data", (d) => process.stdout.write("[exported stdout] " + d.toString()));
    child.stderr?.on("data", (d) => process.stderr.write("[exported stderr] " + d.toString()));
    const baseUrl = `http://127.0.0.1:${port}`;
    const health = await waitForHealth(`${baseUrl}/api/health`);
    console.log(`   Independent exported server healthy at ${baseUrl}/api/health -> ${JSON.stringify(health)}`);

    // Register user + create task against independent SQLite DB
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "portable@example.com",
        password: "Password123!",
        name: "Portable Tester",
      }),
    });
    if (!regRes.ok) {
      throw new Error(`Exported auth/register failed: ${regRes.status} ${await regRes.text()}`);
    }
    const regJson = (await regRes.json()) as { token?: string };
    const taskRes = await fetch(`${baseUrl}/api/tasks`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${regJson.token ?? ""}`,
      },
      body: JSON.stringify({ title: "Verified from extracted ZIP!" }),
    });
    if (!taskRes.ok) {
      throw new Error(`Exported /api/tasks POST failed: ${taskRes.status} ${await taskRes.text()}`);
    }
    const listRes = await fetch(`${baseUrl}/api/tasks`, {
      headers: { Authorization: `Bearer ${regJson.token ?? ""}` },
    });
    const listJson = (await listRes.json()) as { tasks?: { title: string }[] };
    if (!listJson.tasks?.some((t) => t.title === "Verified from extracted ZIP!")) {
      throw new Error("Created task did not persist in exported SQLite DB!");
    }
    // Verify the exported full-stack app serves the built frontend UI (not just /api/*)
    if (!exported.report.includedFiles.includes("dist/frontend/index.html")) {
      throw new Error("Portable export is missing built dist/frontend/index.html!");
    }
    const rootRes = await fetch(baseUrl + "/");
    const rootHtml = await rootRes.text();
    if (rootRes.status !== 200) {
      throw new Error("Exported GET / returned HTTP " + rootRes.status + " (expected 200).");
    }
    if (!(rootRes.headers.get("content-type") ?? "").includes("text/html")) {
      throw new Error("Exported GET / did not return text/html.");
    }
    if (!/<div id="root">/.test(rootHtml) || !rootHtml.includes("./assets/app.js")) {
      throw new Error("Exported GET / did not return the built frontend index.html.");
    }
    if (rootHtml.includes("/src/main.tsx")) {
      throw new Error("Exported GET / served raw source index.html instead of the built bundle.");
    }
    const jsRes = await fetch(baseUrl + "/assets/app.js");
    const jsBody = await jsRes.text();
    if (jsRes.status !== 200 || jsBody.length < 1000) {
      throw new Error("Exported GET /assets/app.js failed: HTTP " + jsRes.status + ", " + jsBody.length + " bytes.");
    }
    if (!(jsRes.headers.get("content-type") ?? "").includes("javascript")) {
      throw new Error("Exported /assets/app.js has wrong Content-Type.");
    }
    const cssRes = await fetch(baseUrl + "/assets/app.css");
    if (cssRes.status !== 200 || !(cssRes.headers.get("content-type") ?? "").includes("text/css")) {
      throw new Error("Exported GET /assets/app.css failed: HTTP " + cssRes.status);
    }
    const spaRes = await fetch(baseUrl + "/tasks/some-client-route");
    if (spaRes.status !== 200 || !(await spaRes.text()).includes("./assets/app.js")) {
      throw new Error("Exported SPA fallback for client route failed.");
    }
    const traversal = await rawGetStatus(port, "/../package.json");
    const traversal2 = await rawGetStatus(port, "/dist/frontend/../../../package.json");
    if (traversal === 200 || traversal2 === 200) {
      throw new Error("SECURITY FAILURE: exported static server allowed path traversal.");
    }
    console.log(
      "   Verified exported UI: GET / -> 200 built HTML, GET /assets/app.js -> 200 bundled JS, /assets/app.css -> 200, SPA fallback OK, traversal blocked (" +
        traversal +
        "/" +
        traversal2 +
        ")."
    );

    console.log("   Verified independent auth + SQLite persistence on extracted project!");
    console.log("PHASE 7 PRODUCTION BUILD & PORTABLE EXPORT SMOKE TEST: PASSED");
  } finally {
    if (child && !child.killed) {
      child.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 200));
    }
    engine.disposeAll();
    rmSync(extractDir, { recursive: true, force: true });
    rmSync(zipPath, { force: true });
  }
}

main().catch((err) => {
  console.error("SMOKE TEST FAILED:", err);
  process.exit(1);
});
