import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { GatewayAIClient } from "../core/ai/gatewayClient";
import { RuntimeClient } from "../core/runtime/runtimeClient";
import { createAppServices } from "../state/appServices";
import { MemoryStorageAdapter } from "../core/storage/memoryAdapter";

describe("Phase 6 Workspace UI — Full-Stack Tabs (API Explorer, SQLite DB, Env & Deps)", () => {
  it("renders full-stack runtime controls, API Explorer routes, SQLite schema/migrations, and Env & Dependencies approval UI", async () => {
    const user = userEvent.setup();
    const storage = new MemoryStorageAdapter();

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/health")) {
        return new Response(JSON.stringify({ status: "ok", version: "0.1.0" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/api/ai/providers")) {
        return new Response(JSON.stringify({ providers: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/api/runtime/status")) {
        return new Response(
          JSON.stringify({
            status: {
              runtimeId: null,
              projectId: "test",
              adapterId: "fullstack-react-node",
              mode: "fullstack",
              state: "idle",
              previewUrl: null,
              previewToken: null,
              port: null,
              pid: null,
              startedAt: null,
              updatedAt: new Date().toISOString(),
              error: null,
              reloadCount: 0,
              lastSyncedAt: null,
            },
            logs: [],
            diagnostics: [],
            capabilities: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("/api/runtime/database/inspect")) {
        return new Response(
          JSON.stringify({
            status: {
              adapter: "sqlite",
              connected: true,
              databaseFile: ".nova-data/app.sqlite",
              tableCount: 1,
              appliedMigrations: 1,
              pendingMigrations: 0,
              error: null,
            },
            tables: [
              {
                name: "users",
                columns: [
                  {
                    name: "id",
                    type: "TEXT",
                    notNull: true,
                    defaultValue: null,
                    primaryKey: true,
                  },
                ],
                foreignKeys: [],
                indexes: [],
                rowCount: 2,
              },
            ],
            migrations: [
              {
                id: "001_init",
                name: "001_init.sql",
                filePath: "database/migrations/001_init.sql",
                checksum: "abc",
                appliedAt: new Date().toISOString(),
                status: "applied",
                hasRollback: true,
                isDestructive: false,
                warnings: [],
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("/api/runtime/database/migrations/preview")) {
        return new Response(
          JSON.stringify({
            pending: [],
            applied: [],
            hasDestructiveChanges: false,
            warnings: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("/api/runtime/dependencies/plan")) {
        return new Response(
          JSON.stringify({
            projectId: "test",
            packageManager: "npm",
            packages: [
              {
                name: "zod",
                version: "^3.24.0",
                section: "dependencies",
                reason: "Declared in package.json (dependencies).",
                alreadyInstalled: false,
              },
            ],
            warnings: [],
            lifecycleScriptsBlocked: true,
            requiresApproval: true,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const fetchImpl = mockFetch as unknown as typeof fetch;
    const services = createAppServices(
      storage,
      new GatewayAIClient("http://127.0.0.1:8787", fetchImpl),
      new RuntimeClient("http://127.0.0.1:8787", fetchImpl)
    );

    const project = await services.projectService.createProject({
      name: "Full-Stack Studio Demo",
      templateId: "fullstack-app",
    });

    render(<App services={services} />);

    // Open the created full-stack project
    await screen.findByText(project.name);
    const openBtn = screen.getByRole("button", { name: /Open/i });
    await user.click(openBtn);

    // Switch to API tab and verify discovered routes + OpenAPI toggle
    const apiTab = await screen.findByRole("button", { name: /^API$/i });
    await user.click(apiTab);
    expect(await screen.findByText("API Explorer")).toBeInTheDocument();
    expect(screen.getByText("/api/auth/register")).toBeInTheDocument();

    // Switch to DB tab and verify SQLite table & migration display
    const dbTab = screen.getByRole("button", { name: /^DB$/i });
    await user.click(dbTab);
    expect(await screen.findByText("SQLite Database")).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getAllByText("001_init.sql").length).toBeGreaterThanOrEqual(2);
    });

    // Switch to Env tab and verify .env.example vars + explicit dependency approval
    const envTab = screen.getByRole("button", { name: /^Env$/i });
    await user.click(envTab);
    expect(await screen.findByText("VITE_APP_TITLE")).toBeInTheDocument();
    expect(screen.getByText("SESSION_SECRET")).toBeInTheDocument();

    const depsSubTab = screen.getByRole("button", { name: /Dependencies/i });
    await user.click(depsSubTab);
    expect(await screen.findByText(/Approve & Install/i)).toBeInTheDocument();
  });
});
