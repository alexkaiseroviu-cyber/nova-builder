// @vitest-environment node
import { describe, expect, it } from "vitest";
import { DeploymentManager } from "../../gateway/deployment/deploymentManager";
import { redactSecrets } from "../../gateway/env";
import {
  detectPostgresSqlIncompatibilities,
  PostgresDatabaseAdapter,
  type PostgresClientLike,
  type PostgresPoolLike,
  validatePostgresConnectionString,
} from "../../gateway/runtime/postgresAdapter";
import { ProjectService } from "../core/projects/projectService";
import { MemoryStorageAdapter } from "../core/storage/memoryAdapter";

async function getFullstackFiles(name: string) {
  const svc = new ProjectService(new MemoryStorageAdapter());
  const proj = await svc.createProject({ name, templateId: "fullstack-app" });
  return proj.files.map((f) => ({ path: f.path, content: f.content }));
}

describe("Phase 7.3 — Deployment Provider System & Security", () => {
  let sampleFiles: { path: string; content: string }[] = [];

  it("distinguishes prepared-only from live remote deployment (no false-success states)", async () => {
    sampleFiles = await getFullstackFiles("Deploy Test");
    const manager = new DeploymentManager({ env: {} });
    const providers = manager.listProviders();
    expect(providers.map((p) => p.id)).toEqual([
      "docker-compose",
      "vercel",
      "render",
      "cloudflare",
    ]);

    const vercelSummary = providers.find((p) => p.id === "vercel");
    expect(vercelSummary?.authenticated).toBe(false);
    expect(vercelSummary?.availability).toBe("unconfigured");

    const prepared = await manager.execute({
      providerId: "vercel",
      projectId: "p1",
      projectName: "Deploy Test",
      files: sampleFiles,
      mode: "prepare",
      config: { connectorId: "vercel", targetName: "nova-demo", environment: "production" },
    });
    expect(prepared.state).toBe("prepared-only");
    expect(prepared.executedRemotely).toBe(false);
    expect(prepared.deploymentUrl).toBeNull();
    expect(prepared.generatedFiles.some((f) => f.path === "vercel.json")).toBe(true);
  });

  it("requires explicit confirmation and fails honestly when server credentials are missing", async () => {
    const manager = new DeploymentManager({ env: {} });

    const unconfirmed = await manager.execute({
      providerId: "vercel",
      projectId: "p1",
      projectName: "Deploy Test",
      files: sampleFiles,
      mode: "deploy",
      confirmed: false,
      config: { connectorId: "vercel", targetName: "nova-demo" },
    });
    expect(unconfirmed.state).toBe("failed");
    expect(unconfirmed.errorMessage).toContain("confirmation");

    const missingCreds = await manager.execute({
      providerId: "vercel",
      projectId: "p1",
      projectName: "Deploy Test",
      files: sampleFiles,
      mode: "deploy",
      confirmed: true,
      config: { connectorId: "vercel", targetName: "nova-demo" },
    });
    expect(missingCreds.state).toBe("failed");
    expect(missingCreds.errorMessage).toContain("VERCEL_TOKEN");
  });

  it("executes Vercel API deployment, polls status, cancels, and redacts secrets with isolated mock fetch", async () => {
    const fakeToken = "vercel_secret_token_987654321";
    const calls: string[] = [];
    const mockFetch = async (url: string, init?: RequestInit): Promise<Response> => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/v13/deployments") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            id: "dpl_test_123",
            url: "nova-demo.vercel.app",
            readyState: "BUILDING",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("/v13/deployments/dpl_test_123")) {
        return new Response(
          JSON.stringify({
            id: "dpl_test_123",
            url: "nova-demo.vercel.app",
            readyState: "READY",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("/cancel") && init?.method === "PATCH") {
        return new Response(JSON.stringify({ id: "dpl_test_123" }), { status: 200 });
      }
      return new Response(`Error leaking ${fakeToken}`, { status: 500 });
    };

    const manager = new DeploymentManager({
      env: { VERCEL_TOKEN: fakeToken },
      fetchImpl: mockFetch,
    });

    const created = await manager.execute({
      providerId: "vercel",
      projectId: "p-live-mock",
      projectName: "Deploy Test",
      files: sampleFiles,
      mode: "deploy",
      confirmed: true,
      config: { connectorId: "vercel", targetName: "nova-demo", environment: "production" },
    });

    expect(created.state).toBe("building");
    expect(created.executedRemotely).toBe(true);
    expect(created.providerDeploymentId).toBe("dpl_test_123");
    expect(created.deploymentUrl).toBe("https://nova-demo.vercel.app");

    const polled = await manager.refreshStatus(created.deploymentId);
    expect(polled.state).toBe("succeeded");

    const cancelled = await manager.cancel(created.deploymentId);
    expect(cancelled.state).toBe("cancelled");
    expect(calls.length).toBe(3);

    // Verify secret redaction
    const redacted = redactSecrets(
      `Authorization: Bearer ${fakeToken} postgresql://admin:mysecretpass@db.example.com:5432/prod`,
      { VERCEL_TOKEN: fakeToken }
    );
    expect(redacted).not.toContain(fakeToken);
    expect(redacted).not.toContain("mysecretpass");
  });

  it("prepares validated Render, Cloudflare, and Docker Compose manifests", async () => {
    const manager = new DeploymentManager({ env: {} });

    for (const [providerId, expectedFile] of [
      ["render", "render.yaml"],
      ["cloudflare", "wrangler.toml"],
      ["docker-compose", "docker-compose.yml"],
    ] as const) {
      const rec = await manager.execute({
        providerId,
        projectId: "p-manifests",
        projectName: "Manifest App",
        files: sampleFiles,
        mode: "prepare",
        config: {
          connectorId: providerId,
          targetName: "manifest-app",
          databaseEngine: "postgresql",
        },
      });
      expect(rec.state).toBe("prepared-only");
      expect(rec.generatedFiles.some((f) => f.path === expectedFile)).toBe(true);
    }
  });
});

describe("Phase 7.5 — PostgreSQL Adapter & SQLite Compatibility", () => {
  it("validates PostgreSQL connection strings and masks credentials", () => {
    const empty = validatePostgresConnectionString("");
    expect(empty.valid).toBe(false);

    const badProto = validatePostgresConnectionString("mysql://user:pw@localhost/db");
    expect(badProto.valid).toBe(false);

    const valid = validatePostgresConnectionString(
      "postgresql://nova_admin:SuperSecretPass99@db.example.com:5432/nova_prod"
    );
    expect(valid.valid).toBe(true);
    expect(valid.maskedTarget).toBe("postgresql://db.example.com:5432/nova_prod");
    expect(valid.maskedTarget).not.toContain("SuperSecretPass99");
    expect(valid.warnings.some((w) => w.includes("sslmode"))).toBe(true);
  });

  it("detects SQLite-only SQL incompatibilities without silently rewriting SQL", () => {
    const issues = detectPostgresSqlIncompatibilities(
      "PRAGMA foreign_keys = ON; CREATE TABLE x (id INTEGER PRIMARY KEY AUTOINCREMENT);"
    );
    expect(issues.length).toBeGreaterThanOrEqual(2);
  });

  it("executes transactional PostgreSQL migrations and rolls back on failure", async () => {
    const executedSql: string[] = [];
    const appliedIds = new Set<string>();

    const mockClient: PostgresClientLike = {
      async query(sql: string, params?: unknown[]) {
        const trimmed = sql.trim();
        executedSql.push(trimmed);
        if (trimmed.startsWith("SELECT id FROM _nova_migrations")) {
          return { rows: Array.from(appliedIds).map((id) => ({ id })) };
        }
        if (trimmed.startsWith("SELECT id, name, checksum")) {
          return {
            rows: Array.from(appliedIds).map((id) => ({
              id,
              name: `${id}.sql`,
              checksum: "abc123",
              applied_at: new Date().toISOString(),
              has_down_sql: false,
            })),
          };
        }
        if (trimmed.includes("FAIL_ME_NOW")) {
          throw new Error("syntax error near FAIL_ME_NOW");
        }
        if (trimmed.startsWith("INSERT INTO _nova_migrations") && params?.[0]) {
          appliedIds.add(String(params[0]));
          return { rows: [] };
        }
        if (trimmed.includes("information_schema.tables")) {
          return { rows: [{ table_name: "tasks" }] };
        }
        if (trimmed.includes("information_schema.columns")) {
          return {
            rows: [
              { column_name: "id", data_type: "integer", is_nullable: "NO", column_default: null },
            ],
          };
        }
        if (trimmed.includes("pg_indexes")) {
          return { rows: [] };
        }
        if (trimmed.includes("COUNT(*)")) {
          return { rows: [{ cnt: 1 }] };
        }
        return { rows: [] };
      },
      release() {},
    };

    const mockPool: PostgresPoolLike = {
      async connect() {
        return mockClient;
      },
      async query(sql: string) {
        if (sql.includes("SELECT version()")) {
          return {
            rows: [{ version: "PostgreSQL 16.4 on x86_64", db_name: "nova_test" }],
          };
        }
        if (sql.includes('SELECT * FROM "users"')) {
          return {
            rows: [{ id: 1, email: "a@b.com", password_hash: "scrypt$secret" }],
          };
        }
        if (sql.includes("COUNT(*)")) {
          return { rows: [{ cnt: 1 }] };
        }
        return { rows: [] };
      },
      async end() {},
    };

    const adapter = new PostgresDatabaseAdapter(() => mockPool);
    const conn = "postgresql://user:pass@localhost:5432/nova_test";

    const health = await adapter.checkHealth(conn);
    expect(health.ok).toBe(true);
    expect(health.databaseName).toBe("nova_test");

    const okFiles = [
      {
        path: "database/migrations/001_init.sql",
        content: "CREATE TABLE tasks (id SERIAL PRIMARY KEY, title TEXT NOT NULL);",
      },
    ];
    const res = await adapter.applyMigrations(conn, okFiles);
    expect(res.applied.length).toBe(1);
    expect(res.inspection.status.adapter).toBe("postgresql");
    expect(executedSql).toContain("BEGIN");
    expect(executedSql).toContain("COMMIT");

    // Verify rollback on failing migration
    const badFiles = [
      ...okFiles,
      {
        path: "database/migrations/002_bad.sql",
        content: "FAIL_ME_NOW;",
      },
    ];
    await expect(adapter.applyMigrations(conn, badFiles)).rejects.toThrow(
      "rolled back"
    );
    expect(executedSql).toContain("ROLLBACK");

    // Verify sample row redaction
    const sample = await adapter.getTableSample(conn, "users", 10);
    expect(sample.rows[0]?.password_hash).toBe("[REDACTED]");
  });
});
