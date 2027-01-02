// @vitest-environment node
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertSandboxStateTransition,
  canTransitionSandboxState,
  clampSandboxResourceLimits,
  createDockerSecurityPosture,
  createLocalProcessSecurityPosture,
} from "../core/sandbox/contracts";
import type {
  DockerCommandResult,
  DockerCommandRunner,
} from "../../gateway/sandbox/dockerCommandRunner";
import { DockerSandboxRuntime } from "../../gateway/sandbox/dockerSandboxRuntime";
import { SandboxManager } from "../../gateway/sandbox/sandboxManager";
import {
  SandboxSecurityError,
  sanitizeContainerEnv,
  validateContainerImage,
  validateSandboxMountPath,
  validateSandboxProjectId,
} from "../../gateway/sandbox/sandboxValidation";
import { createGatewayServer } from "../../gateway/server";

class FakeDockerRunner implements DockerCommandRunner {
  public readonly calls: string[][] = [];
  public available = true;
  public daemonRunning = true;
  public containerRunning = true;
  public staleContainers: string[] = [];
  public staleNetworks: string[] = [];

  async exec(args: readonly string[]): Promise<DockerCommandResult> {
    this.calls.push([...args]);
    const cmd = args[0];

    if (!this.available) {
      return {
        exitCode: null,
        stdout: "",
        stderr: "spawn docker ENOENT",
        timedOut: false,
        canceled: false,
        notFound: true,
      };
    }

    if (cmd === "info") {
      if (!this.daemonRunning) {
        return {
          exitCode: 1,
          stdout: "",
          stderr: "Cannot connect to the Docker daemon",
          timedOut: false,
          canceled: false,
          notFound: false,
        };
      }
      return {
        exitCode: 0,
        stdout: "27.3.1\n",
        stderr: "",
        timedOut: false,
        canceled: false,
        notFound: false,
      };
    }

    if (cmd === "network" && args[1] === "create") {
      return { exitCode: 0, stdout: "net-123\n", stderr: "", timedOut: false, canceled: false, notFound: false };
    }
    if (cmd === "network" && args[1] === "ls") {
      return {
        exitCode: 0,
        stdout: this.staleNetworks.join("\n"),
        stderr: "",
        timedOut: false,
        canceled: false,
        notFound: false,
      };
    }
    if (cmd === "network" && args[1] === "rm") {
      return { exitCode: 0, stdout: args[2] ?? "", stderr: "", timedOut: false, canceled: false, notFound: false };
    }
    if (cmd === "run") {
      const id = `cid-${this.calls.length.toString().padStart(8, "0")}`;
      return { exitCode: 0, stdout: `${id}\n`, stderr: "", timedOut: false, canceled: false, notFound: false };
    }
    if (cmd === "inspect") {
      return {
        exitCode: 0,
        stdout: this.containerRunning ? "true\n" : "false\n",
        stderr: "",
        timedOut: false,
        canceled: false,
        notFound: false,
      };
    }
    if (cmd === "ps") {
      return {
        exitCode: 0,
        stdout: this.staleContainers.join("\n"),
        stderr: "",
        timedOut: false,
        canceled: false,
        notFound: false,
      };
    }
    if (cmd === "rm") {
      return { exitCode: 0, stdout: args[2] ?? "", stderr: "", timedOut: false, canceled: false, notFound: false };
    }
    return { exitCode: 0, stdout: "", stderr: "", timedOut: false, canceled: false, notFound: false };
  }
}

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("Phase 11 — Containerized Sandbox Runtime", () => {
  it("enforces deterministic sandbox state transitions and clamps resource limits", () => {
    expect(canTransitionSandboxState("idle", "creating")).toBe(true);
    expect(canTransitionSandboxState("idle", "healthy")).toBe(false);
    expect(() => assertSandboxStateTransition("stopped", "healthy")).toThrow(
      /Invalid sandbox state transition/
    );

    const clamped = clampSandboxResourceLimits({
      cpuLimit: "99",
      memoryMb: 16,
      diskMb: 99999,
      maxDurationMs: 100,
      pidsLimit: 10,
    });
    expect(clamped.cpuLimit).toBe("4.0");
    expect(clamped.memoryMb).toBe(128);
    expect(clamped.diskMb).toBe(2048);
    expect(clamped.maxDurationMs).toBe(10_000);
    expect(clamped.pidsLimit).toBe(32);
  });

  it("reports truthful security posture and never claims container isolation for local process", () => {
    const local = createLocalProcessSecurityPosture();
    expect(local.isolationLevel).toBe("local-process-only");
    expect(local.nonRootUser).toBe(false);
    expect(local.warnings[0]).toMatch(/NOT active/i);

    const docker = createDockerSecurityPosture("none");
    expect(docker.isolationLevel).toBe("container-oci");
    expect(docker.nonRootUser).toBe(true);
    expect(docker.dockerSocketMounted).toBe(false);
    expect(docker.hostRootMounted).toBe(false);
    expect(docker.capabilitiesDropped).toBe(true);
    expect(docker.noNewPrivileges).toBe(true);
  });

  it("blocks invalid project IDs, host-root mounts, docker socket mounts, symlink escapes, and AI secret env leakage", () => {
    expect(() => validateSandboxProjectId("../escape")).toThrow(SandboxSecurityError);
    expect(() => validateContainerImage("node:22;rm -rf /")).toThrow(SandboxSecurityError);

    const base = makeTempDir("nova-sbx-sec-");
    const validChild = path.join(base, "proj-1");
    mkdirSync(validChild, { recursive: true });
    expect(validateSandboxMountPath(validChild, base)).toBe(validChild);

    expect(() => validateSandboxMountPath("/", base)).toThrow(/root/i);
    expect(() => validateSandboxMountPath("/var/run/docker.sock", base)).toThrow(/forbidden/i);
    expect(() => validateSandboxMountPath(base, base)).toThrow(/dedicated project directory/i);

    const outside = makeTempDir("nova-sbx-outside-");
    const symlinkMount = path.join(base, "sym-proj");
    symlinkSync(outside, symlinkMount);
    expect(() => validateSandboxMountPath(symlinkMount, base)).toThrow(/symbolic link/i);

    const cleanedEnv = sanitizeContainerEnv({
      NODE_ENV: "development",
      OPENAI_API_KEY: "sk-secret",
      ANTHROPIC_API_KEY: "sk-ant-secret",
      VERCEL_TOKEN: "v-secret",
      APP_PUBLIC: "ok",
    });
    expect(cleanedEnv).toEqual({ NODE_ENV: "development", APP_PUBLIC: "ok" });
  });

  it("degrades truthfully when Docker is unavailable", async () => {
    const runner = new FakeDockerRunner();
    runner.available = false;
    const runtime = new DockerSandboxRuntime({
      runner,
      workspaceBaseDir: makeTempDir("nova-sbx-unavail-"),
    });

    const caps = await runtime.getCapabilitiesSummary();
    expect(caps.dockerAvailable).toBe(false);
    expect(caps.daemonReachable).toBe(false);
    expect(caps.supportedBackends).toEqual(["local-process"]);
    expect(caps.recommendedBackend).toBe("local-process");

    const snap = await runtime.createAndStart(
      { projectId: "proj-1", backend: "docker-oci" },
      [{ path: "index.html", content: "<h1>Hi</h1>" }]
    );
    expect(snap.state).toBe("unavailable");
    expect(snap.lastError).toMatch(/Docker CLI is not installed/i);
  });

  it("runs hardened Docker container lifecycle with non-root, cap-drop, isolated PostgreSQL, sync, health, stop, and stale cleanup", async () => {
    const runner = new FakeDockerRunner();
    const base = makeTempDir("nova-sbx-live-");
    const runtime = new DockerSandboxRuntime({
      runner,
      workspaceBaseDir: base,
      maxConcurrentSandboxes: 1,
    });

    const snap = await runtime.createAndStart(
      {
        projectId: "proj-alpha",
        backend: "docker-oci",
        enablePostgres: true,
        resourceLimits: { memoryMb: 256, cpuLimit: "0.5" },
      },
      [{ path: "index.js", content: "console.log('ok');" }]
    );

    expect(snap.state).toBe("healthy");
    expect(snap.containerId).toBeTruthy();
    expect(snap.postgresContainerId).toBeTruthy();
    expect(snap.networkName).toMatch(/^nova-net-/);
    expect(snap.securityPosture.isolationLevel).toBe("container-oci");

    const appRunCall = runner.calls.find(
      (c) => c[0] === "run" && c.includes("--read-only")
    );
    expect(appRunCall).toBeDefined();
    expect(appRunCall).toContain("--user");
    expect(appRunCall).toContain("1000:1000");
    expect(appRunCall).toContain("--cap-drop=ALL");
    expect(appRunCall).toContain("--security-opt=no-new-privileges:true");
    expect(appRunCall?.join(" ")).not.toContain("docker.sock");

    await expect(
      runtime.createAndStart(
        { projectId: "proj-beta", backend: "docker-oci" },
        [{ path: "index.js", content: "" }]
      )
    ).rejects.toThrow(/Concurrent sandbox limit reached/i);

    const syncRes = await runtime.syncFiles("proj-alpha", [
      { path: "index.js", content: "console.log('updated');" },
    ]);
    expect(syncRes.synced).toBe(1);

    runner.containerRunning = false;
    const unhealthy = await runtime.healthCheck("proj-alpha");
    expect(unhealthy.healthy).toBe(false);
    expect(unhealthy.status).toBe("unhealthy");

    runner.staleContainers = ["stale-cid-1", snap.containerId!];
    runner.staleNetworks = ["nova-net-old", snap.networkName!];
    const cleanup = await runtime.cleanupStale();
    expect(cleanup.removedContainers).toEqual(["stale-cid-1"]);
    expect(cleanup.removedNetworks).toEqual(["nova-net-old"]);

    const stopped = await runtime.stop("proj-alpha");
    expect(stopped?.state).toBe("stopped");
    expect(runtime.inspect("proj-alpha")).toBeNull();
  });

  it("exposes /api/sandbox/* gateway routes cleanly", async () => {
    const runner = new FakeDockerRunner();
    const sandboxManager = new SandboxManager({
      runner,
      workspaceBaseDir: makeTempDir("nova-sbx-gw-"),
    });
    const gw = createGatewayServer({ sandboxManager });
    await new Promise<void>((resolve) => gw.server.listen(0, "127.0.0.1", resolve));
    const addr = gw.server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const capRes = await fetch(`${baseUrl}/api/sandbox/capabilities`);
      expect(capRes.status).toBe(200);
      const caps = (await capRes.json()) as { daemonReachable: boolean };
      expect(caps.daemonReachable).toBe(true);

      const startRes = await fetch(`${baseUrl}/api/sandbox/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: "gw-proj",
          backend: "docker-oci",
          files: [{ path: "app.js", content: "console.log(1)" }],
        }),
      });
      expect(startRes.status).toBe(200);
      const started = (await startRes.json()) as { state: string };
      expect(started.state).toBe("healthy");

      const stopRes = await fetch(`${baseUrl}/api/sandbox/stop`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: "gw-proj" }),
      });
      expect(stopRes.status).toBe(200);
    } finally {
      await sandboxManager.shutdownAll();
      await new Promise<void>((resolve) => gw.server.close(() => resolve()));
    }
  });
});
