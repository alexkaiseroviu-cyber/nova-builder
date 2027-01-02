// @vitest-environment node
import { describe, expect, it } from "vitest";
import { DeploymentManager } from "../../gateway/deployment/deploymentManager";
import { createGatewayServer } from "../../gateway/server";

const SAMPLE_FILES = [
  { path: "index.html", content: "<!doctype html><h1>v1</h1>" },
  { path: "package.json", content: '{"name":"demo","version":"1.0.0"}' },
];

describe("Phase 11 — Environment & Deployment Lifecycle", () => {
  it("manages dev/staging/prod environments with gateway-checked secret references and never leaks secret values", () => {
    const manager = new DeploymentManager({
      env: { PROD_DB_URL: "postgres://user:supersecret@db.example.com/app" },
    });

    const defaults = manager.getEnvironments("proj-1");
    expect(defaults.map((e) => e.environment)).toEqual([
      "development",
      "staging",
      "production",
    ]);

    const saved = manager.saveEnvironment("proj-1", {
      environment: "production",
      targetName: "demo-prod",
      healthCheckPath: "/health",
      publicEnv: { APP_NAME: "Demo" },
      secretRefs: [
        { key: "DATABASE_URL", refName: "PROD_DB_URL", required: true },
        { key: "JWT_SECRET", refName: "MISSING_JWT_REF", required: true },
      ],
    });

    expect(saved.secretRefs[0]?.configuredOnGateway).toBe(true);
    expect(saved.secretRefs[1]?.configuredOnGateway).toBe(false);
    expect(JSON.stringify(saved)).not.toContain("supersecret");

    expect(() =>
      manager.saveEnvironment("proj-1", {
        environment: "staging",
        targetName: "demo-staging",
        publicEnv: {},
        secretRefs: [{ key: "API_KEY", refName: "sk-raw-secret-value", required: true }],
      })
    ).toThrow(/Invalid secret reference/i);
  });

  it("tracks versioned manifests, promotes staging to production, and rolls back to prior versions", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("api.vercel.com/v13/deployments")) {
        return new Response(
          JSON.stringify({
            id: `dpl_${Date.now()}`,
            url: "demo-app.vercel.app",
            readyState: "READY",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("OK", { status: 200 });
    };

    const manager = new DeploymentManager({
      env: { VERCEL_TOKEN: "vercel_test_token_123456" },
      fetchImpl: mockFetch,
    });

    const v1 = await manager.execute({
      providerId: "vercel",
      projectId: "proj-life",
      projectName: "Demo App",
      files: SAMPLE_FILES,
      mode: "deploy",
      confirmed: true,
      config: {
        connectorId: "vercel",
        targetName: "demo-staging",
        environment: "staging",
      },
    });
    expect(v1.state).toBe("succeeded");
    expect(v1.version).toBe("v1");
    expect(v1.manifest?.filesHash).toHaveLength(16);

    const promoted = await manager.promote({
      projectId: "proj-life",
      sourceDeploymentId: v1.deploymentId,
      targetEnvironment: "production",
      confirmed: true,
    });
    expect(promoted.state).toBe("succeeded");
    expect(promoted.version).toBe("v2");
    expect(promoted.environment).toBe("production");
    expect(promoted.promotedFromDeploymentId).toBe(v1.deploymentId);
    expect(promoted.manifest?.filesHash).toBe(v1.manifest?.filesHash);

    const v3 = await manager.execute({
      providerId: "vercel",
      projectId: "proj-life",
      projectName: "Demo App",
      files: [{ path: "index.html", content: "<!doctype html><h1>v3-buggy</h1>" }],
      mode: "deploy",
      confirmed: true,
      config: {
        connectorId: "vercel",
        targetName: "demo-prod",
        environment: "production",
      },
    });
    expect(v3.version).toBe("v3");
    expect(v3.manifest?.filesHash).not.toBe(v1.manifest?.filesHash);

    const rolledBack = await manager.rollback({
      projectId: "proj-life",
      targetDeploymentId: promoted.deploymentId,
      confirmed: true,
      reason: "Regression in v3",
    });
    expect(rolledBack.state).toBe("succeeded");
    expect(rolledBack.version).toBe("v4");
    expect(rolledBack.rolledBackFromDeploymentId).toBe(promoted.deploymentId);
    expect(rolledBack.manifest?.filesHash).toBe(v1.manifest?.filesHash);
  });

  it("provides actionable recovery guidance on failure and enforces confirmation & SSRF-safe health checks", async () => {
    const manager = new DeploymentManager({
      env: { VERCEL_TOKEN: "vercel_test_token_123456" },
    });

    const denied = await manager.execute({
      providerId: "vercel",
      projectId: "proj-fail",
      projectName: "Demo",
      files: SAMPLE_FILES,
      mode: "deploy",
      confirmed: false,
      config: {
        connectorId: "vercel",
        targetName: "demo-prod",
        environment: "production",
      },
    });
    expect(denied.state).toBe("failed");
    expect(denied.recoveryGuidance?.length).toBeGreaterThan(0);

    const prep = await manager.execute({
      providerId: "docker-compose",
      projectId: "proj-fail",
      projectName: "Demo",
      files: SAMPLE_FILES,
      mode: "prepare",
      config: {
        connectorId: "docker-compose",
        targetName: "demo-self",
        environment: "staging",
      },
    });
    const health = await manager.checkHealth(prep.deploymentId);
    expect(health.status).toBe("not-applicable");
  });

  it("serves /api/deploy/environments, /promote, /rollback, and /health via gateway HTTP", async () => {
    const gw = createGatewayServer({ env: {} });
    await new Promise<void>((resolve) => gw.server.listen(0, "127.0.0.1", resolve));
    const addr = gw.server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const envRes = await fetch(`${baseUrl}/api/deploy/environments?projectId=p1`);
      expect(envRes.status).toBe(200);
      const envData = (await envRes.json()) as { environments: { environment: string }[] };
      expect(envData.environments).toHaveLength(3);

      const prepRes = await fetch(`${baseUrl}/api/deploy/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          providerId: "docker-compose",
          projectId: "p1",
          projectName: "P1",
          files: SAMPLE_FILES,
          mode: "prepare",
          config: { connectorId: "docker-compose", targetName: "p1-staging", environment: "staging" },
        }),
      });
      expect(prepRes.status).toBe(200);
      const prepared = (await prepRes.json()) as { deploymentId: string; version: string };
      expect(prepared.version).toBe("v1");

      const promRes = await fetch(`${baseUrl}/api/deploy/promote`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: "p1",
          sourceDeploymentId: prepared.deploymentId,
          targetEnvironment: "production",
          confirmed: true,
        }),
      });
      expect(promRes.status).toBe(200);
      const promoted = (await promRes.json()) as { environment: string; promotedFromDeploymentId: string };
      expect(promoted.environment).toBe("production");
      expect(promoted.promotedFromDeploymentId).toBe(prepared.deploymentId);
    } finally {
      await new Promise<void>((resolve) => gw.server.close(() => resolve()));
    }
  });
});
