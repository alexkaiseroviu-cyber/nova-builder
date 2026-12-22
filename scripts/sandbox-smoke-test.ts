import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type {
  DockerCommandResult,
  DockerCommandRunner,
} from "../gateway/sandbox/dockerCommandRunner.js";
import { SandboxManager } from "../gateway/sandbox/sandboxManager.js";
import { createGatewayServer } from "../gateway/server.js";

class SmokeDockerRunner implements DockerCommandRunner {
  async exec(args: readonly string[]): Promise<DockerCommandResult> {
    const cmd = args[0];
    if (cmd === "info") {
      return { exitCode: 0, stdout: "27.3.1\n", stderr: "", timedOut: false, canceled: false, notFound: false };
    }
    if (cmd === "run") {
      return { exitCode: 0, stdout: "smoke-cid-001\n", stderr: "", timedOut: false, canceled: false, notFound: false };
    }
    if (cmd === "inspect") {
      return { exitCode: 0, stdout: "true\n", stderr: "", timedOut: false, canceled: false, notFound: false };
    }
    if (cmd === "ps" || (cmd === "network" && args[1] === "ls")) {
      return { exitCode: 0, stdout: "", stderr: "", timedOut: false, canceled: false, notFound: false };
    }
    return { exitCode: 0, stdout: "ok\n", stderr: "", timedOut: false, canceled: false, notFound: false };
  }
}

async function main() {
  // 1. Check real host Docker detection truthfully
  const hostSandbox = new SandboxManager();
  const hostCaps = await hostSandbox.getCapabilities();
  console.log(
    `[smoke:sandbox] Host Docker detection: available=${hostCaps.dockerAvailable}, daemonReachable=${hostCaps.daemonReachable} (${hostCaps.reason})`
  );

  // 2. Boot real Gateway with injected Docker runner for deterministic end-to-end HTTP lifecycle
  const tempRoot = mkdtempSync(path.join(tmpdir(), "nova-smoke-sbx-"));
  const sandboxManager = new SandboxManager({
    runner: new SmokeDockerRunner(),
    workspaceBaseDir: tempRoot,
  });

  const gw = createGatewayServer({
    env: { SMOKE_DB_URL: "postgres://user:secret-should-never-leak@db.local/app" },
    sandboxManager,
  });

  await new Promise<void>((resolve) => gw.server.listen(0, "127.0.0.1", resolve));
  const addr = gw.server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;
  console.log(`[smoke:sandbox] Gateway listening at ${baseUrl}`);

  try {
    // Sandbox lifecycle over HTTP
    const startRes = await fetch(`${baseUrl}/api/sandbox/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: "smoke-proj",
        backend: "docker-oci",
        networkPolicy: "none",
        files: [{ path: "index.html", content: "<h1>Sandbox Smoke</h1>" }],
      }),
    });
    assert.equal(startRes.status, 200);
    const snap = (await startRes.json()) as {
      state: string;
      securityPosture: { isolationLevel: string; nonRootUser: boolean; dockerSocketMounted: boolean };
    };
    assert.equal(snap.state, "healthy");
    assert.equal(snap.securityPosture.isolationLevel, "container-oci");
    assert.equal(snap.securityPosture.nonRootUser, true);
    assert.equal(snap.securityPosture.dockerSocketMounted, false);

    const syncRes = await fetch(`${baseUrl}/api/sandbox/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: "smoke-proj",
        files: [{ path: "index.html", content: "<h1>Updated</h1>" }],
      }),
    });
    assert.equal(syncRes.status, 200);

    const healthRes = await fetch(`${baseUrl}/api/sandbox/health`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: "smoke-proj" }),
    });
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as { healthy: boolean };
    assert.equal(health.healthy, true);

    const stopRes = await fetch(`${baseUrl}/api/sandbox/stop`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: "smoke-proj" }),
    });
    assert.equal(stopRes.status, 200);

    // Deployment lifecycle over HTTP
    const saveEnvRes = await fetch(`${baseUrl}/api/deploy/environments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: "smoke-proj",
        environment: {
          environment: "staging",
          targetName: "smoke-staging",
          healthCheckPath: "/",
          publicEnv: { APP_ENV: "staging" },
          secretRefs: [{ key: "DATABASE_URL", refName: "SMOKE_DB_URL", required: true }],
        },
      }),
    });
    assert.equal(saveEnvRes.status, 200);
    const savedEnvText = await saveEnvRes.text();
    assert.equal(savedEnvText.includes("secret-should-never-leak"), false);

    const execRes = await fetch(`${baseUrl}/api/deploy/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        providerId: "docker-compose",
        projectId: "smoke-proj",
        projectName: "Smoke Project",
        files: [{ path: "index.html", content: "<h1>Deploy Smoke</h1>" }],
        mode: "prepare",
        config: {
          connectorId: "docker-compose",
          targetName: "smoke-staging",
          environment: "staging",
        },
      }),
    });
    assert.equal(execRes.status, 200);
    const dep = (await execRes.json()) as { deploymentId: string; version: string };
    assert.equal(dep.version, "v1");

    const promRes = await fetch(`${baseUrl}/api/deploy/promote`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: "smoke-proj",
        sourceDeploymentId: dep.deploymentId,
        targetEnvironment: "production",
        confirmed: true,
      }),
    });
    assert.equal(promRes.status, 200);
    const promoted = (await promRes.json()) as { version: string; environment: string };
    assert.equal(promoted.version, "v2");
    assert.equal(promoted.environment, "production");

    const rbRes = await fetch(`${baseUrl}/api/deploy/rollback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: "smoke-proj",
        targetDeploymentId: dep.deploymentId,
        confirmed: true,
      }),
    });
    assert.equal(rbRes.status, 200);

    console.log("[smoke:sandbox] All Sandbox Runtime & Deployment Lifecycle checks PASSED.");
  } finally {
    await sandboxManager.shutdownAll();
    await new Promise<void>((resolve) => gw.server.close(() => resolve()));
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

void main().catch((err) => {
  console.error("[smoke:sandbox] FAILED:", err);
  process.exit(1);
});
