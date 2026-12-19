import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DatabaseSchemaPanel } from "../components/workspace/DatabaseSchemaPanel";
import type { RuntimeClient } from "../core/runtime/runtimeClient";

const pgInspection = {
  status: {
    adapter: "postgresql",
    connected: true,
    databasePath: "postgresql://db.example.com:5432/nova",
    appliedMigrations: 0,
    pendingMigrations: 1,
  },
  tables: [
    {
      name: "tasks",
      rowCount: 2,
      columns: [{ name: "id", type: "integer", notNull: true, primaryKey: true }],
      foreignKeys: [],
      indexes: [],
    },
  ],
  migrations: [],
};

const pgPreview = {
  pending: [{ id: "001_init", name: "001_init.sql", filePath: "database/migrations/001_init.sql" }],
  applied: [],
  hasDestructiveChanges: false,
  warnings: [],
  incompatibilities: [],
};

function makeRuntimeClient() {
  return {
    inspectDatabase: vi.fn(async () => ({
      status: { adapter: "sqlite", connected: true, databasePath: "x", appliedMigrations: 0, pendingMigrations: 0 },
      tables: [],
      migrations: [],
    })),
    previewMigrations: vi.fn(async () => ({ pending: [], applied: [], hasDestructiveChanges: false, warnings: [] })),
    applyMigrations: vi.fn(async () => ({ applied: [], inspection: null })),
    getTableSample: vi.fn(async () => ({ tableName: "tasks", columns: [], rows: [], totalRows: 0 })),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Phase 7 review fixes — DB tab PostgreSQL mode", () => {
  it("routes PostgreSQL refresh, apply, and sample rows to PostgreSQL endpoints only", async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      calls.push({ url, body });
      if (url === "/api/database/postgres/health") {
        return new Response(
          JSON.stringify({ ok: true, maskedTarget: "postgresql://db.example.com:5432/nova", serverVersion: "PostgreSQL 16", databaseName: "nova", error: null }),
          { status: 200 }
        );
      }
      if (url === "/api/database/postgres/inspect") return new Response(JSON.stringify(pgInspection), { status: 200 });
      if (url === "/api/database/postgres/migrations/preview") return new Response(JSON.stringify(pgPreview), { status: 200 });
      if (url === "/api/database/postgres/migrations/apply") {
        return new Response(JSON.stringify({ applied: [{ id: "001_init" }], inspection: pgInspection }), { status: 200 });
      }
      if (url === "/api/database/postgres/sample") {
        return new Response(JSON.stringify({ tableName: "tasks", columns: ["id"], rows: [{ id: 1 }], totalRows: 1 }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: "unexpected " + url }), { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const client = makeRuntimeClient();
    const user = userEvent.setup();
    render(
      <DatabaseSchemaPanel
        projectId="p1"
        files={[{ path: "database/migrations/001_init.sql", content: "CREATE TABLE tasks (id SERIAL PRIMARY KEY);" }]}
        gatewayReachable
        runtimeClient={client as unknown as RuntimeClient}
        onJumpToFile={() => {}}
        onRequestAiSchemaChange={() => {}}
      />
    );

    await waitFor(() => expect(client.inspectDatabase).toHaveBeenCalled());
    expect(screen.getByText("SQLite Database")).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText("Database engine"), "postgresql");
    expect(await screen.findByText("PostgreSQL Database")).toBeInTheDocument();
    expect(screen.queryByText("SQLite Database")).not.toBeInTheDocument();

    const sqliteCallsBefore = client.inspectDatabase.mock.calls.length;
    const conn = "postgresql://nova:secretpw@db.example.com:5432/nova";
    await user.type(screen.getByLabelText("PostgreSQL connection string"), conn);
    await user.click(screen.getByRole("button", { name: "Inspect" }));

    expect(await screen.findByText("tasks")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Refresh PostgreSQL schema" }));
    await waitFor(() =>
      expect(calls.filter((c) => c.url === "/api/database/postgres/inspect").length).toBeGreaterThanOrEqual(2)
    );

    await user.click(screen.getByRole("button", { name: /Apply Pending/ }));
    await waitFor(() =>
      expect(calls.some((c) => c.url === "/api/database/postgres/migrations/apply")).toBe(true)
    );
    const applyCall = calls.find((c) => c.url === "/api/database/postgres/migrations/apply")!;
    expect(applyCall.body.confirmDestructive).toBe(false);
    expect(applyCall.body.connectionString).toBe(conn);

    await user.click(await screen.findByRole("button", { name: "Sample Rows" }));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/database/postgres/sample")).toBe(true));
    const sampleCall = calls.find((c) => c.url === "/api/database/postgres/sample")!;
    expect(sampleCall.body.tableName).toBe("tasks");
    expect(sampleCall.body.connectionString).toBe(conn);

    expect(calls.some((c) => c.url === "/api/database/postgres/migrations/preview")).toBe(true);
    for (const c of calls.filter((c) => c.url !== "/api/database/postgres/health")) {
      if (c.url.startsWith("/api/database/postgres/")) expect(c.body.connectionString).toBe(conn);
    }

    // Never touch SQLite runtime endpoints while in PostgreSQL mode
    expect(client.inspectDatabase.mock.calls.length).toBe(sqliteCallsBefore);
    expect(client.previewMigrations.mock.calls.length).toBe(sqliteCallsBefore);
    expect(client.applyMigrations).not.toHaveBeenCalled();
    expect(client.getTableSample).not.toHaveBeenCalled();
  });

  it("prompts for a connection string when none is entered and no gateway DATABASE_URL exists", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/database/postgres/health") {
        return new Response(
          JSON.stringify({ ok: false, maskedTarget: "not configured", serverVersion: null, databaseName: null, error: "PostgreSQL connection string (DATABASE_URL) is not configured." }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ error: "should not be called" }), { status: 400 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const client = makeRuntimeClient();
    const user = userEvent.setup();
    render(
      <DatabaseSchemaPanel
        projectId="p1"
        files={[]}
        gatewayReachable
        runtimeClient={client as unknown as RuntimeClient}
        onJumpToFile={() => {}}
        onRequestAiSchemaChange={() => {}}
      />
    );
    await user.selectOptions(screen.getByLabelText("Database engine"), "postgresql");
    await user.click(await screen.findByRole("button", { name: "Inspect" }));
    expect(await screen.findByText(/Enter a PostgreSQL connection string/)).toBeInTheDocument();
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls).not.toContain("/api/database/postgres/inspect");
    expect(client.inspectDatabase).toHaveBeenCalledTimes(1);
  });
});
