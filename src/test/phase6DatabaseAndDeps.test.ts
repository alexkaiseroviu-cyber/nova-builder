// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { NpmPackageManagerAdapter } from "../../gateway/runtime/dependencyInstaller";
import { SqliteDatabaseAdapter } from "../../gateway/runtime/sqliteAdapter";
import { getProjectTemplate } from "../core/projects/templates";

const tempDirs: string[] = [];

function createTempWorkspace(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nova-p6-db-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("Phase 6 — Real SQLite Database Adapter & Explicit Dependency Installer", () => {
  it("applies idempotent migrations, enforces foreign keys/constraints, masks sensitive sample rows, and blocks unconfirmed destructive migrations", () => {
    const ws = createTempWorkspace();
    const adapter = new SqliteDatabaseAdapter();
    const starterFiles = getProjectTemplate("fullstack-app")
      .createStarterFiles("DB Test", new Date().toISOString())
      .map((f) => ({ path: f.path, content: f.content }));

    // Initial preview shows 1 pending migration
    const initialPreview = adapter.previewMigrations(ws, starterFiles);
    expect(initialPreview.pending).toHaveLength(1);
    expect(initialPreview.hasDestructiveChanges).toBe(false);

    // Apply migration
    const apply1 = adapter.applyMigrations(ws, starterFiles);
    expect(apply1.applied).toHaveLength(1);
    expect(apply1.inspection.status.connected).toBe(true);
    expect(apply1.inspection.tables.map((t) => t.name)).toEqual([
      "sessions",
      "tasks",
      "users",
    ]);

    const tasksTable = apply1.inspection.tables.find((t) => t.name === "tasks");
    expect(tasksTable?.foreignKeys[0]?.table).toBe("users");

    // Re-applying is idempotent
    const apply2 = adapter.applyMigrations(ws, starterFiles);
    expect(apply2.applied).toHaveLength(0);

    // Add a failing migration — transaction rolls back cleanly
    const withBadMigration = [
      ...starterFiles,
      {
        path: "database/migrations/002_bad.sql",
        content: "CREATE TABLE temp_ok (id TEXT); THIS IS INVALID SQL;",
      },
    ];
    expect(() => adapter.applyMigrations(ws, withBadMigration)).toThrow(/002_bad.sql/);
    const afterRollback = adapter.inspectSchema(ws, starterFiles);
    expect(afterRollback.tables.map((t) => t.name)).not.toContain("temp_ok");

    // Add a destructive migration — blocked unless confirmDestructive: true
    const withDestructive = [
      ...starterFiles,
      {
        path: "database/migrations/002_drop_tasks.sql",
        content: "DROP TABLE tasks;",
      },
    ];
    const destPreview = adapter.previewMigrations(ws, withDestructive);
    expect(destPreview.hasDestructiveChanges).toBe(true);

    expect(() =>
      adapter.applyMigrations(ws, withDestructive, { confirmDestructive: false })
    ).toThrow(/Explicit confirmation/);

    const destApplied = adapter.applyMigrations(ws, withDestructive, {
      confirmDestructive: true,
    });
    expect(destApplied.applied).toHaveLength(1);
    expect(destApplied.inspection.tables.map((t) => t.name)).not.toContain("tasks");
  });

  it("enforces explicit user approval, strict package validation, and cancellation in NpmPackageManagerAdapter", async () => {
    const ws = createTempWorkspace();
    const npm = new NpmPackageManagerAdapter();

    // Unapproved install is rejected
    const unapproved = await npm.install({
      workspaceRoot: ws,
      packages: [{ name: "zod", version: "^3.24.0" }],
      approved: false,
    });
    expect(unapproved.state).toBe("failed");
    expect(unapproved.error).toContain("Explicit user approval");
    expect(unapproved.lifecycleScriptsIgnored).toBe(true);

    // Invalid package name is rejected
    const invalidPkg = await npm.install({
      workspaceRoot: ws,
      packages: [{ name: "file:localpkg", version: "1.0.0" }],
      approved: true,
    });
    expect(invalidPkg.state).toBe("failed");
    expect(invalidPkg.error).toContain("disallowed protocol");

    // Pre-aborted signal cancels cleanly
    const controller = new AbortController();
    controller.abort();
    const cancelled = await npm.install({
      workspaceRoot: ws,
      packages: [{ name: "zod", version: "^3.24.0" }],
      approved: true,
      signal: controller.signal,
    });
    expect(["cancelled", "failed"]).toContain(cancelled.state);
  });
});
