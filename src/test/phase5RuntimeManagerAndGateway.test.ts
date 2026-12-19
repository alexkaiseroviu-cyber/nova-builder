// @vitest-environment node
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildProcess } from "node:child_process";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { RuntimeManager } from "../../gateway/runtime/runtimeManager";
import { createGatewayServer } from "../../gateway/server";
import { getProjectTemplate } from "../core/projects/templates";
import type { RuntimeStatusPayload } from "../core/runtime/contracts";

function createFakeChild(): ChildProcess & {
  stdout: PassThrough;
  stderr: PassThrough;
  killedSignal: string | null;
} {
  const child = new EventEmitter() as ChildProcess & {
    stdout: PassThrough;
    stderr: PassThrough;
    killedSignal: string | null;
  };
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.killedSignal = null;
  Object.defineProperty(child, "killed", {
    get: () => child.killedSignal !== null,
  });
  Object.defineProperty(child, "exitCode", {
    value: null,
    writable: true,
  });
  child.kill = ((signal?: NodeJS.Signals) => {
    child.killedSignal = signal ?? "SIGTERM";
    setTimeout(() => child.emit("exit", 0, child.killedSignal), 5);
    return true;
  }) as ChildProcess["kill"];
  return child;
}

describe("Phase 5 — RuntimeManager Lifecycle & Real Child-Process Gateway Integration", () => {
  const activeManagers: RuntimeManager[] = [];

  afterEach(async () => {
    while (activeManagers.length > 0) {
      const m = activeManagers.pop()!;
      await m.shutdownAll();
    }
  });

  const sampleReactFiles = getProjectTemplate("react-web").createStarterFiles(
    "Runtime Test App",
    new Date().toISOString()
  );

  it("prevents duplicate child processes on concurrent or repeated start clicks", async () => {
    let spawnCount = 0;
    const manager = new RuntimeManager({
      spawnImpl: () => {
        spawnCount += 1;
        const fake = createFakeChild();
        setTimeout(() => {
          fake.stdout.emit(
            "data",
            Buffer.from('__NOVA_READY__:{"port":45123,"pid":99999}\n')
          );
        }, 20);
        return fake;
      },
    });
    activeManagers.push(manager);

    const [p1, p2] = await Promise.all([
      manager.start("proj-dup", sampleReactFiles),
      manager.start("proj-dup", sampleReactFiles),
    ]);
    const p3 = await manager.start("proj-dup", sampleReactFiles);

    expect(spawnCount).toBe(1);
    expect(p1.status.state).toBe("running");
    expect(p2.status.state).toBe("running");
    expect(p3.status.state).toBe("running");
  });

  it("handles startup timeout, cancellation, port conflict, and unexpected crash cleanly", async () => {
    // 1. Startup timeout
    const timeoutFake = createFakeChild();
    const mgrTimeout = new RuntimeManager({
      defaultStartupTimeoutMs: 600,
      spawnImpl: () => timeoutFake,
    });
    activeManagers.push(mgrTimeout);

    const timeoutRes = await mgrTimeout.start("proj-timeout", sampleReactFiles, {
      startupTimeoutMs: 500,
    });
    expect(timeoutRes.status.state).toBe("failed");
    expect(timeoutRes.status.error?.code).toBe("startup_timeout");
    expect(timeoutFake.killedSignal).toBe("SIGTERM");

    // 2. Cancellation
    const cancelFake = createFakeChild();
    const mgrCancel = new RuntimeManager({ spawnImpl: () => cancelFake });
    activeManagers.push(mgrCancel);
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 30);
    const cancelRes = await mgrCancel.start(
      "proj-cancel",
      sampleReactFiles,
      undefined,
      ac.signal
    );
    expect(cancelRes.status.state).toBe("failed");
    expect(cancelRes.status.error?.code).toBe("cancelled");

    // 3. Port conflict
    const portFake = createFakeChild();
    const mgrPort = new RuntimeManager({
      spawnImpl: () => {
        setTimeout(() => {
          portFake.stderr.emit(
            "data",
            Buffer.from(
              '__NOVA_BOOT_ERROR__:{"code":"EADDRINUSE","message":"Port 45000 is already in use"}\n'
            )
          );
        }, 15);
        return portFake;
      },
    });
    activeManagers.push(mgrPort);
    const portRes = await mgrPort.start("proj-port", sampleReactFiles);
    expect(portRes.status.state).toBe("failed");
    expect(portRes.status.error?.code).toBe("port_conflict");

    // 4. Unexpected crash after running
    const crashFake = createFakeChild();
    const mgrCrash = new RuntimeManager({
      spawnImpl: () => {
        setTimeout(() => {
          crashFake.stdout.emit(
            "data",
            Buffer.from('__NOVA_READY__:{"port":45124,"pid":99998}\n')
          );
        }, 10);
        return crashFake;
      },
    });
    activeManagers.push(mgrCrash);
    const started = await mgrCrash.start("proj-crash", sampleReactFiles);
    expect(started.status.state).toBe("running");

    crashFake.emit("exit", 1, null);
    const afterCrash = mgrCrash.getStatus("proj-crash");
    expect(afterCrash.status.state).toBe("failed");
    expect(afterCrash.status.error?.code).toBe("process_crashed");
  });

  it("runs a real React/TS project in an isolated child process through the gateway, syncs edits, captures compile errors, enforces security, and cleans up", async () => {
    const { server, runtimeManager } = createGatewayServer({
      host: "127.0.0.1",
      port: 0,
      allowedOrigins: ["http://localhost:5173"],
    });
    activeManagers.push(runtimeManager);

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      // Disallowed CORS origin rejected
      const badOriginRes = await fetch(`${baseUrl}/api/runtime/status?projectId=p1`, {
        headers: { Origin: "https://evil.example.com" },
      });
      expect(badOriginRes.status).toBe(403);

      // Start real React+TS project
      const startRes = await fetch(`${baseUrl}/api/runtime/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: "real-e2e-proj",
          files: sampleReactFiles.map((f) => ({ path: f.path, content: f.content })),
        }),
      });
      expect(startRes.status).toBe(200);
      const started = (await startRes.json()) as RuntimeStatusPayload;
      expect(started.status.state).toBe("running");
      expect(started.status.previewUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
      expect(started.status.pid).toBeGreaterThan(0);

      const previewUrl = started.status.previewUrl!;

      // Real HTTP preview serves index.html with preview bridge
      const htmlRes = await fetch(previewUrl);
      expect(htmlRes.status).toBe(200);
      const html = await htmlRes.text();
      expect(html).toContain("<title>Runtime Test App</title>");
      expect(html).toContain("data-nova-preview-bridge");

      // Real esbuild bundles /src/main.tsx into browser ESM
      const jsRes = await fetch(`${previewUrl}src/main.tsx`);
      expect(jsRes.status).toBe(200);
      const jsBundle = await jsRes.text();
      expect(jsBundle).toContain("Runtime Test App");

      // Sync file update -> triggers reload & serves updated content
      const syncRes = await fetch(`${baseUrl}/api/runtime/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: "real-e2e-proj",
          files: [
            {
              path: "src/App.tsx",
              content:
                'export function App() { return <h1>Updated Live Reload Title</h1>; }',
            },
          ],
        }),
      });
      expect(syncRes.status).toBe(200);
      const syncBody = (await syncRes.json()) as {
        synced: boolean;
        reloaded: boolean;
        status: { reloadCount: number };
      };
      expect(syncBody.synced).toBe(true);
      expect(syncBody.reloaded).toBe(true);
      expect(syncBody.status.reloadCount).toBe(1);

      const updatedJs = await (await fetch(`${previewUrl}src/main.tsx`)).text();
      expect(updatedJs).toContain("Updated Live Reload Title");

      // Introduce syntax error -> captured as structured diagnostic with file & line
      await fetch(`${baseUrl}/api/runtime/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: "real-e2e-proj",
          files: [
            {
              path: "src/App.tsx",
              content: "export function App() {\n  return <div>Broken JSX;\n}",
            },
          ],
        }),
      });
      await fetch(`${previewUrl}src/main.tsx`);
      await new Promise((r) => setTimeout(r, 100));

      const statusAfterErr = (await (
        await fetch(`${baseUrl}/api/runtime/status?projectId=real-e2e-proj`)
      ).json()) as RuntimeStatusPayload;
      const tsDiag = statusAfterErr.diagnostics.find(
        (d) => d.source === "compiler" && d.severity === "error"
      );
      expect(tsDiag).toBeDefined();
      expect(tsDiag?.filePath).toBe("src/App.tsx");
      expect(tsDiag?.line).toBeGreaterThan(0);

      // Browser diagnostic token check
      const badTokenRes = await fetch(`${baseUrl}/api/runtime/diagnostics/report`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: "real-e2e-proj",
          token: "wrong-token",
          severity: "error",
          category: "runtime",
          message: "Should be rejected",
        }),
      });
      expect(badTokenRes.status).toBe(403);

      const goodTokenRes = await fetch(`${baseUrl}/api/runtime/diagnostics/report`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: "real-e2e-proj",
          token: started.status.previewToken,
          severity: "error",
          category: "runtime",
          message: "ReferenceError: foo is not defined",
          filePath: "src/App.tsx",
          line: 3,
        }),
      });
      expect(goodTokenRes.status).toBe(200);

      // Stop runtime -> cleans up process & stops listening
      const stopRes = await fetch(`${baseUrl}/api/runtime/stop`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: "real-e2e-proj" }),
      });
      expect(stopRes.status).toBe(200);
      const stopped = (await stopRes.json()) as RuntimeStatusPayload;
      expect(stopped.status.state).toBe("stopped");
      expect(stopped.status.previewUrl).toBeNull();
    } finally {
      await runtimeManager.shutdownAll();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 15_000);
});
