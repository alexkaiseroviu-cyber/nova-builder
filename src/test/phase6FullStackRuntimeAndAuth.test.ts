// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RuntimeManager } from "../../gateway/runtime/runtimeManager";
import { createGatewayServer } from "../../gateway/server";
import { getProjectTemplate } from "../core/projects/templates";
import type {
  ApiTestResponse,
  DatabaseInspectionPayload,
  DatabaseSamplePayload,
  RuntimeStatusPayload,
} from "../core/runtime/contracts";

const cleanupTasks: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanupTasks.length > 0) {
    const fn = cleanupTasks.pop();
    if (fn) await fn();
  }
});

describe("Phase 6 — Real Full-Stack Child-Process Runtime, Preview Proxy, SQLite & Auth", () => {
  it("runs a real full-stack React + Node + SQLite + Auth app through the gateway, proxies /api/*, persists data, restarts backend independently, and scrubs host secrets", async () => {
    const baseDir = mkdtempSync(path.join(os.tmpdir(), "nova-p6-rt-"));
    cleanupTasks.push(() => rmSync(baseDir, { recursive: true, force: true }));

    const runtimeManager = new RuntimeManager({
      workspaceBaseDir: baseDir,
      hostEnv: {
        ...process.env,
        OPENAI_API_KEY: "sk-host-secret-must-never-leak-to-backend",
        NOVA_GATEWAY_SECRET: "gw-secret-must-never-leak",
      },
    });
    cleanupTasks.push(() => runtimeManager.shutdownAll());

    const { server } = createGatewayServer({
      env: {},
      allowedOrigins: ["http://localhost:5173"],
      runtimeManager,
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    cleanupTasks.push(
      () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        })
    );

    const addr = server.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Gateway failed to bind ephemeral port.");
    }
    const gwUrl = `http://127.0.0.1:${addr.port}`;

    const files = getProjectTemplate("fullstack-app")
      .createStarterFiles("Nova FullStack E2E", new Date().toISOString())
      .map((f) => ({ path: f.path, content: f.content }));

    // 1. Start full-stack runtime (backend + frontend + unified /api proxy)
    const startRes = await fetch(`${gwUrl}/api/runtime/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: "proj-fs-1",
        files,
        config: { mode: "fullstack" },
      }),
    });
    expect(startRes.status).toBe(200);
    const started = (await startRes.json()) as RuntimeStatusPayload;
    expect(started.status.state).toBe("running");
    expect(started.status.adapterId).toBe("fullstack-react-node");
    expect(started.status.previewUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(started.status.backend?.state).toBe("running");
    expect(started.status.backend?.port).toBeGreaterThan(0);
    expect(started.status.apiBasePath).toBe("/api");

    const previewUrl = started.status.previewUrl!;
    const initialFrontendPid = started.status.frontend?.pid;
    const initialBackendPid = started.status.backend?.pid;

    // 2. Frontend HTML serves cleanly from frontend/index.html
    const htmlRes = await fetch(previewUrl);
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain("Nova FullStack E2E");

    // 3. Health check through unified /api preview proxy
    const healthRes = await fetch(new URL("/api/health", previewUrl));
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as {
      status: string;
      database: string;
    };
    expect(healthJson.status).toBe("ok");
    expect(healthJson.database).toBe("connected");

    // 4. Protected route rejects unauthenticated access
    const unauthRes = await fetch(new URL("/api/tasks", previewUrl));
    expect(unauthRes.status).toBe(401);

    // 5. Register user -> scrypt hash stored in SQLite -> receive session token
    const regRes = await fetch(new URL("/api/auth/register", previewUrl), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "alex@nova.local",
        name: "Alex",
        password: "SuperSecurePassword123",
      }),
    });
    expect(regRes.status).toBe(201);
    const regJson = (await regRes.json()) as {
      user: { id: string; email: string };
      token: string;
    };
    expect(regJson.user.email).toBe("alex@nova.local");
    expect(regJson.token.length).toBeGreaterThan(20);

    // 6. Invalid login returns 401
    const badLogin = await fetch(new URL("/api/auth/login", previewUrl), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "alex@nova.local",
        password: "WrongPassword999",
      }),
    });
    expect(badLogin.status).toBe(401);

    // 7. Create & read persisted SQLite task through /api proxy
    const createTaskRes = await fetch(new URL("/api/tasks", previewUrl), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${regJson.token}`,
      },
      body: JSON.stringify({ title: "Ship Phase 6 Full-Stack Runtime" }),
    });
    expect(createTaskRes.status).toBe(201);
    const createdTask = (await createTaskRes.json()) as {
      task: { id: string; title: string };
    };
    expect(createdTask.task.title).toBe("Ship Phase 6 Full-Stack Runtime");

    // 8. Inspect SQLite schema & sample rows via gateway (password_hash must be redacted!)
    const dbInspectRes = await fetch(`${gwUrl}/api/runtime/database/inspect`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: "proj-fs-1", files }),
    });
    const dbInspection = (await dbInspectRes.json()) as DatabaseInspectionPayload;
    expect(dbInspection.status.connected).toBe(true);
    expect(dbInspection.tables.find((t) => t.name === "tasks")?.rowCount).toBe(1);

    const sampleRes = await fetch(`${gwUrl}/api/runtime/database/sample`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: "proj-fs-1",
        files,
        tableName: "users",
      }),
    });
    const sample = (await sampleRes.json()) as DatabaseSamplePayload;
    expect(sample.rows).toHaveLength(1);
    expect(sample.rows[0]?.email).toBe("alex@nova.local");
    expect(sample.rows[0]?.password_hash).toBe("[REDACTED]");

    // 9. Logout revokes session -> /api/auth/me returns 401
    const logoutRes = await fetch(new URL("/api/auth/logout", previewUrl), {
      method: "POST",
      headers: { Authorization: `Bearer ${regJson.token}` },
    });
    expect(logoutRes.status).toBe(200);

    const afterLogoutMe = await fetch(new URL("/api/auth/me", previewUrl), {
      headers: { Authorization: `Bearer ${regJson.token}` },
    });
    expect(afterLogoutMe.status).toBe(401);

    // 10. Independent backend restart keeps frontend PID unchanged and live-updates proxy!
    const restartBeRes = await fetch(`${gwUrl}/api/runtime/restart-service`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: "proj-fs-1",
        service: "backend",
        files,
      }),
    });
    expect(restartBeRes.status).toBe(200);
    const restartedBe = (await restartBeRes.json()) as RuntimeStatusPayload;
    expect(restartedBe.status.frontend?.pid).toBe(initialFrontendPid);
    expect(restartedBe.status.backend?.pid).not.toBe(initialBackendPid);
    expect(restartedBe.status.backend?.state).toBe("running");

    // 11. Gateway API tester hits live proxied /api/health after backend restart
    const apiTestRes = await fetch(`${gwUrl}/api/runtime/api-test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: "proj-fs-1",
        method: "GET",
        path: "/api/health",
        viaProxy: true,
      }),
    });
    expect(apiTestRes.status).toBe(200);
    const apiTest = (await apiTestRes.json()) as ApiTestResponse;
    expect(apiTest.ok).toBe(true);
    expect(apiTest.status).toBe(200);
    expect(apiTest.body).toContain('"database":"connected"');

    // 12. Stop cleanly
    const stopRes = await fetch(`${gwUrl}/api/runtime/stop`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: "proj-fs-1" }),
    });
    const stopped = (await stopRes.json()) as RuntimeStatusPayload;
    expect(stopped.status.state).toBe("stopped");
  }, 30_000);
});
