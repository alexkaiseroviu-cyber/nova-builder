import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { RuntimeManager } from "../gateway/runtime/runtimeManager.js";
import { createGatewayServer } from "../gateway/server.js";
import { getProjectTemplate } from "../src/core/projects/templates.js";
import type {
  DatabaseInspectionPayload,
  DatabaseSamplePayload,
  RuntimeStatusPayload,
} from "../src/core/runtime/contracts.js";

async function main(): Promise<void> {
  const baseDir = mkdtempSync(path.join(os.tmpdir(), "nova-fullstack-smoke-"));
  const runtimeManager = new RuntimeManager({
    workspaceBaseDir: baseDir,
    hostEnv: {
      ...process.env,
      OPENAI_API_KEY: "sk-smoke-host-secret-must-not-leak",
    },
  });
  const { server } = createGatewayServer({
    env: {},
    allowedOrigins: ["http://localhost:5173"],
    runtimeManager,
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Gateway failed to bind.");
  }
  const gwUrl = `http://127.0.0.1:${addr.port}`;
  console.log(`[Smoke] Gateway listening at ${gwUrl}`);

  try {
    const projectId = "smoke-fullstack-1";
    const files = getProjectTemplate("fullstack-app")
      .createStarterFiles("Smoke FullStack App", new Date().toISOString())
      .map((f) => ({ path: f.path, content: f.content }));

    // 1. Start full-stack runtime
    const startRes = await fetch(`${gwUrl}/api/runtime/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId,
        files,
        config: { mode: "fullstack" },
      }),
    });
    const started = (await startRes.json()) as RuntimeStatusPayload;
    if (started.status.state !== "running" || !started.status.previewUrl || !started.status.backend?.url) {
      throw new Error(`Full-stack runtime failed to start: ${JSON.stringify(started.status)}`);
    }
    const previewUrl = started.status.previewUrl;
    console.log(
      `[Smoke] Full-stack running: preview=${previewUrl} (pid ${started.status.frontend?.pid}), backend=${started.status.backend.url} (pid ${started.status.backend.pid})`
    );

    // 2. Verify frontend HTML + proxied /api/health
    const html = await (await fetch(previewUrl)).text();
    if (!html.includes("Smoke FullStack App")) {
      throw new Error("Frontend HTML did not render project title.");
    }
    const healthRes = await fetch(new URL("/api/health", previewUrl));
    const health = (await healthRes.json()) as { status: string; database: string };
    if (healthRes.status !== 200 || health.status !== "ok" || health.database !== "connected") {
      throw new Error(`Proxied /api/health failed: ${JSON.stringify(health)}`);
    }
    console.log(`[Smoke] Frontend HTML (${html.length} bytes) + proxied /api/health OK (SQLite ${health.database})`);

    // 3. Register + Login + Protected SQLite CRUD via /api proxy
    const regRes = await fetch(new URL("/api/auth/register", previewUrl), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "smoke@nova.local",
        name: "Smoke Tester",
        password: "SmokePassword1234",
      }),
    });
    const reg = (await regRes.json()) as { token?: string; user?: { email: string } };
    if (regRes.status !== 201 || !reg.token) {
      throw new Error(`Auth register failed: ${JSON.stringify(reg)}`);
    }

    const taskRes = await fetch(new URL("/api/tasks", previewUrl), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${reg.token}`,
      },
      body: JSON.stringify({ title: "Verify SQLite persistence through /api proxy" }),
    });
    if (taskRes.status !== 201) {
      throw new Error(`Task creation failed with status ${taskRes.status}`);
    }

    // 4. Inspect SQLite tables & verify password_hash redaction
    const inspect = (await (
      await fetch(`${gwUrl}/api/runtime/database/inspect`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, files }),
      })
    ).json()) as DatabaseInspectionPayload;
    const sample = (await (
      await fetch(`${gwUrl}/api/runtime/database/sample`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, files, tableName: "users" }),
      })
    ).json()) as DatabaseSamplePayload;
    if (sample.rows[0]?.password_hash !== "[REDACTED]") {
      throw new Error("Expected password_hash to be redacted in sample rows.");
    }
    console.log(
      `[Smoke] SQLite verified: ${inspect.tables.length} tables, tasks=${inspect.tables.find((t) => t.name === "tasks")?.rowCount}, users.password_hash=[REDACTED]`
    );

    // 5. Restart backend independently & verify frontend PID stays identical
    const fePidBefore = started.status.frontend?.pid;
    const bePidBefore = started.status.backend?.pid;
    const restarted = (await (
      await fetch(`${gwUrl}/api/runtime/restart-service`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, service: "backend", files }),
      })
    ).json()) as RuntimeStatusPayload;
    if (
      restarted.status.frontend?.pid !== fePidBefore ||
      restarted.status.backend?.pid === bePidBefore
    ) {
      throw new Error("Independent backend restart did not preserve frontend process.");
    }
    const postRestartHealth = await fetch(new URL("/api/health", previewUrl));
    if (postRestartHealth.status !== 200) {
      throw new Error("Proxy failed after independent backend restart.");
    }
    console.log(
      `[Smoke] Independent backend restart OK (FE pid unchanged=${fePidBefore}, BE pid ${bePidBefore} -> ${restarted.status.backend?.pid})`
    );

    // 6. Trigger real backend TypeScript compile diagnostic
    const brokenFiles = files.map((f) =>
      f.path === "backend/src/server.ts"
        ? { ...f, content: "const broken: number = 'oops'; export const x = (;" }
        : f
    );
    const brokenRestart = (await (
      await fetch(`${gwUrl}/api/runtime/restart-service`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, service: "backend", files: brokenFiles }),
      })
    ).json()) as RuntimeStatusPayload;
    const compilerDiag = brokenRestart.diagnostics.find(
      (d) => d.serviceType === "backend" && d.source === "compiler"
    );
    if (!compilerDiag) {
      throw new Error("Expected real backend compiler diagnostic to be captured.");
    }
    console.log(
      `[Smoke] Captured real backend compiler diagnostic at ${compilerDiag.filePath}:${compilerDiag.line} — ${compilerDiag.message}`
    );

    // 7. Stop & verify temp workspace cleanup
    const stopped = (await (
      await fetch(`${gwUrl}/api/runtime/stop`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId }),
      })
    ).json()) as RuntimeStatusPayload;
    if (stopped.status.state !== "stopped") {
      throw new Error("Runtime did not stop cleanly.");
    }
    const projectTempDir = path.join(baseDir, projectId);
    if (existsSync(projectTempDir)) {
      throw new Error(`Expected temp workspace ${projectTempDir} to be removed.`);
    }
    console.log("[Smoke] Clean stop & temp workspace removal verified. PASS!");
  } finally {
    await runtimeManager.shutdownAll();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(baseDir, { recursive: true, force: true });
  }
}

void main().catch((err) => {
  console.error("[Smoke] FAILED:", err);
  process.exit(1);
});
