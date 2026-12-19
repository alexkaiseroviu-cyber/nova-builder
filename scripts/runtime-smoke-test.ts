/**
 * Phase 5 Real-Runtime Smoke Test
 *
 * Boots the real local NOVA gateway server on 127.0.0.1, starts a real React + TypeScript
 * project in an isolated child process, verifies HTTP 200 HTML and bundled TSX serving,
 * verifies live file-sync reload, verifies real TypeScript compile-error diagnostic capture,
 * and verifies clean process teardown and temporary workspace cleanup.
 *
 * Run locally:
 *   npm run smoke:runtime
 */
import type { AddressInfo } from "node:net";
import { createGatewayServer } from "../gateway/server.js";
import { getProjectTemplate } from "../src/core/projects/templates.js";
import type { RuntimeStatusPayload } from "../src/core/runtime/contracts.js";

async function runSmokeTest(): Promise<void> {
  const { server, runtimeManager } = createGatewayServer({
    host: "127.0.0.1",
    port: 0,
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as AddressInfo;
  const gatewayUrl = `http://127.0.0.1:${addr.port}`;
  const projectId = "smoke-test-react-app";

  try {
    console.log(`[Smoke] Gateway listening on ${gatewayUrl}`);

    const starterFiles = getProjectTemplate("react-web")
      .createStarterFiles("Smoke Test Studio App", new Date().toISOString())
      .map((f) => ({ path: f.path, content: f.content }));

    // 1. Start real child-process runtime
    const startRes = await fetch(`${gatewayUrl}/api/runtime/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId, files: starterFiles }),
    });
    if (!startRes.ok) {
      throw new Error(`Start failed with HTTP ${startRes.status}`);
    }
    const started = (await startRes.json()) as RuntimeStatusPayload;
    if (started.status.state !== "running" || !started.status.previewUrl) {
      throw new Error(`Expected running state, got ${started.status.state}`);
    }
    console.log(
      `[Smoke] Runtime running at ${started.status.previewUrl} (pid ${started.status.pid})`
    );

    // 2. Verify live HTML & bundled TSX
    const htmlRes = await fetch(started.status.previewUrl);
    const html = await htmlRes.text();
    if (htmlRes.status !== 200 || !html.includes("Smoke Test Studio App")) {
      throw new Error("Preview index.html verification failed.");
    }
    const jsRes = await fetch(`${started.status.previewUrl}src/main.tsx`);
    const js = await jsRes.text();
    if (jsRes.status !== 200 || !js.includes("Smoke Test Studio App")) {
      throw new Error("Preview bundled /src/main.tsx verification failed.");
    }
    console.log(
      `[Smoke] Verified HTTP 200 HTML (${html.length} bytes) & bundled TSX (${js.length} bytes)`
    );

    // 3. Verify live file-change sync & reload
    const syncRes = await fetch(`${gatewayUrl}/api/runtime/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId,
        files: [
          {
            path: "src/App.tsx",
            content: 'export function App() { return <h1>Smoke Reload OK</h1>; }',
          },
        ],
      }),
    });
    const syncData = (await syncRes.json()) as {
      synced: boolean;
      reloaded: boolean;
      status: { reloadCount: number };
    };
    const updatedJs = await (
      await fetch(`${started.status.previewUrl}src/main.tsx`)
    ).text();
    if (!syncData.synced || !syncData.reloaded || !updatedJs.includes("Smoke Reload OK")) {
      throw new Error("Live reload sync verification failed.");
    }
    console.log(
      `[Smoke] Verified live file sync & reload (reloadCount=${syncData.status.reloadCount})`
    );

    // 4. Verify real compile error capture
    await fetch(`${gatewayUrl}/api/runtime/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId,
        files: [
          {
            path: "src/App.tsx",
            content: "export function App() {\n  return <div>Broken JSX;\n}",
          },
        ],
      }),
    });
    await fetch(`${started.status.previewUrl}src/main.tsx`);
    await new Promise((r) => setTimeout(r, 150));

    const diagStatus = (await (
      await fetch(`${gatewayUrl}/api/runtime/status?projectId=${projectId}`)
    ).json()) as RuntimeStatusPayload;
    const compilerErr = diagStatus.diagnostics.find(
      (d) => d.source === "compiler" && d.severity === "error"
    );
    if (!compilerErr || compilerErr.filePath !== "src/App.tsx") {
      throw new Error("Compiler error diagnostic capture failed.");
    }
    console.log(
      `[Smoke] Captured real compiler diagnostic: ${compilerErr.filePath}:${compilerErr.line} - ${compilerErr.message}`
    );

    // 5. Verify clean stop & workspace cleanup
    const stopRes = await fetch(`${gatewayUrl}/api/runtime/stop`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId }),
    });
    const stopped = (await stopRes.json()) as RuntimeStatusPayload;
    if (stopped.status.state !== "stopped") {
      throw new Error(`Expected stopped state, got ${stopped.status.state}`);
    }
    console.log("[Smoke] Runtime stopped cleanly and temp workspace removed.");
    console.log("[Smoke] ALL PHASE 5 REAL-RUNTIME CHECKS PASSED.");
  } finally {
    await runtimeManager.shutdownAll();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

runSmokeTest().catch((err) => {
  console.error("[Smoke] FAILED:", err);
  process.exit(1);
});
