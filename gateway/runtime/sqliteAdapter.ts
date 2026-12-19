import { createHash } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  discoverMigrationFiles,
  maskSensitiveRow,
  validateSqlIdentifier,
} from "../../src/core/fullstack/databaseSchema.js";
import type {
  DatabaseColumnInfo,
  DatabaseForeignKeyInfo,
  DatabaseIndexInfo,
  DatabaseInspectionPayload,
  DatabaseSamplePayload,
  DatabaseStatusSummary,
  DatabaseTableInfo,
  MigrationPreview,
  MigrationRecord,
  RuntimeFileInput,
} from "../../src/core/runtime/contracts.js";

export interface DatabaseAdapter {
  readonly kind: "sqlite";
  getDatabasePath(workspaceRoot: string): string;
  inspectSchema(
    workspaceRoot: string,
    files: readonly RuntimeFileInput[]
  ): DatabaseInspectionPayload;
  previewMigrations(
    workspaceRoot: string,
    files: readonly RuntimeFileInput[]
  ): MigrationPreview;
  applyMigrations(
    workspaceRoot: string,
    files: readonly RuntimeFileInput[],
    options?: { confirmDestructive?: boolean }
  ): {
    applied: MigrationRecord[];
    inspection: DatabaseInspectionPayload;
  };
  getTableSample(
    workspaceRoot: string,
    tableName: string,
    limit?: number
  ): DatabaseSamplePayload;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

function ensureMigrationsTable(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS _nova_migrations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      checksum TEXT NOT NULL,
      applied_at TEXT NOT NULL,
      has_down_sql INTEGER NOT NULL DEFAULT 0
    );
  `);
}

function openProjectDb(dbPath: string): DatabaseSync {
  mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA foreign_keys = ON;");
  ensureMigrationsTable(db);
  return db;
}

export class SqliteDatabaseAdapter implements DatabaseAdapter {
  public readonly kind = "sqlite" as const;

  public getDatabasePath(workspaceRoot: string): string {
    return path.join(workspaceRoot, ".nova-data", "app.sqlite");
  }

  public inspectSchema(
    workspaceRoot: string,
    files: readonly RuntimeFileInput[]
  ): DatabaseInspectionPayload {
    const dbPath = this.getDatabasePath(workspaceRoot);
    const migrationFiles = discoverMigrationFiles(files);

    if (!existsSync(dbPath)) {
      const migrations: MigrationRecord[] = migrationFiles.map((m) => ({
        id: m.id,
        name: m.name,
        filePath: m.filePath,
        checksum: sha256(m.sql),
        appliedAt: null,
        status: "pending",
        hasRollback: m.hasRollback,
        isDestructive: m.isDestructive,
        warnings: m.warnings,
      }));
      const status: DatabaseStatusSummary = {
        adapter: "sqlite",
        connected: false,
        databaseFile: ".nova-data/app.sqlite",
        tableCount: 0,
        appliedMigrations: 0,
        pendingMigrations: migrations.length,
        error: null,
      };
      return { status, tables: [], migrations };
    }

    const db = openProjectDb(dbPath);
    try {
      const appliedRows = db
        .prepare(
          "SELECT id, name, checksum, applied_at, has_down_sql FROM _nova_migrations ORDER BY applied_at ASC"
        )
        .all() as Array<{
        id: string;
        name: string;
        checksum: string;
        applied_at: string;
        has_down_sql: number;
      }>;
      const appliedMap = new Map(appliedRows.map((r) => [r.id, r]));

      const migrations: MigrationRecord[] = migrationFiles.map((m) => {
        const applied = appliedMap.get(m.id);
        return {
          id: m.id,
          name: m.name,
          filePath: m.filePath,
          checksum: sha256(m.sql),
          appliedAt: applied?.applied_at ?? null,
          status: applied ? "applied" : "pending",
          hasRollback: m.hasRollback,
          isDestructive: m.isDestructive,
          warnings: m.warnings,
        };
      });

      const tableRows = db
        .prepare(
          `SELECT name FROM sqlite_master
           WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != '_nova_migrations'
           ORDER BY name ASC`
        )
        .all() as Array<{ name: string }>;

      const tables: DatabaseTableInfo[] = tableRows.map(({ name }) => {
        const safeName = validateSqlIdentifier(name);
        const colRows = db
          .prepare(`PRAGMA table_info("${safeName}")`)
          .all() as Array<{
          name: string;
          type: string;
          notnull: number;
          dflt_value: string | null;
          pk: number;
        }>;
        const columns: DatabaseColumnInfo[] = colRows.map((c) => ({
          name: c.name,
          type: c.type || "TEXT",
          notNull: Boolean(c.notnull),
          defaultValue: c.dflt_value,
          primaryKey: Boolean(c.pk),
        }));

        const fkRows = db
          .prepare(`PRAGMA foreign_key_list("${safeName}")`)
          .all() as Array<{
          table: string;
          from: string;
          to: string;
          on_update: string;
          on_delete: string;
        }>;
        const foreignKeys: DatabaseForeignKeyInfo[] = fkRows.map((fk) => ({
          table: fk.table,
          fromColumn: fk.from,
          toColumn: fk.to,
          onUpdate: fk.on_update,
          onDelete: fk.on_delete,
        }));

        const idxList = db
          .prepare(`PRAGMA index_list("${safeName}")`)
          .all() as Array<{ name: string; unique: number }>;
        const indexes: DatabaseIndexInfo[] = idxList.map((idx) => {
          const info = db
            .prepare(`PRAGMA index_info("${idx.name.replace(/"/g, '""')}")`)
            .all() as Array<{ name: string }>;
          return {
            name: idx.name,
            unique: Boolean(idx.unique),
            columns: info.map((i) => i.name).filter(Boolean),
          };
        });

        const countRow = db
          .prepare(`SELECT COUNT(*) as cnt FROM "${safeName}"`)
          .get() as { cnt: number };

        return {
          name: safeName,
          columns,
          foreignKeys,
          indexes,
          rowCount: Number(countRow?.cnt ?? 0),
        };
      });

      const appliedCount = migrations.filter((m) => m.status === "applied").length;
      const pendingCount = migrations.filter((m) => m.status === "pending").length;

      return {
        status: {
          adapter: "sqlite",
          connected: true,
          databaseFile: ".nova-data/app.sqlite",
          tableCount: tables.length,
          appliedMigrations: appliedCount,
          pendingMigrations: pendingCount,
          error: null,
        },
        tables,
        migrations,
      };
    } finally {
      db.close();
    }
  }

  public previewMigrations(
    workspaceRoot: string,
    files: readonly RuntimeFileInput[]
  ): MigrationPreview {
    const inspection = this.inspectSchema(workspaceRoot, files);
    const pending = inspection.migrations.filter((m) => m.status === "pending");
    const applied = inspection.migrations.filter((m) => m.status === "applied");
    const warnings = pending.flatMap((m) =>
      m.warnings.map((w) => `${m.name}: ${w}`)
    );
    const hasDestructiveChanges = pending.some((m) => m.isDestructive);

    return {
      pending,
      applied,
      hasDestructiveChanges,
      warnings,
    };
  }

  public applyMigrations(
    workspaceRoot: string,
    files: readonly RuntimeFileInput[],
    options: { confirmDestructive?: boolean } = {}
  ): {
    applied: MigrationRecord[];
    inspection: DatabaseInspectionPayload;
  } {
    const migrationFiles = discoverMigrationFiles(files);
    const dbPath = this.getDatabasePath(workspaceRoot);
    const db = openProjectDb(dbPath);
    const newlyApplied: MigrationRecord[] = [];

    try {
      const existingRows = db
        .prepare("SELECT id FROM _nova_migrations")
        .all() as Array<{ id: string }>;
      const existingIds = new Set(existingRows.map((r) => r.id));

      const pendingFiles = migrationFiles.filter((m) => !existingIds.has(m.id));

      // Enforce explicit confirmation for destructive migrations
      const destructive = pendingFiles.filter((m) => m.isDestructive);
      if (destructive.length > 0 && !options.confirmDestructive) {
        const names = destructive.map((m) => m.name).join(", ");
        throw new Error(
          `Destructive migration detected (${names}). Explicit confirmation (confirmDestructive: true) is required before applying.`
        );
      }

      for (const m of pendingFiles) {
        const checksum = sha256(m.sql);
        const appliedAt = new Date().toISOString();
        db.exec("BEGIN");
        try {
          db.exec(m.sql);
          db.prepare(
            "INSERT INTO _nova_migrations (id, name, checksum, applied_at, has_down_sql) VALUES (?, ?, ?, ?, ?)"
          ).run(m.id, m.name, checksum, appliedAt, m.hasRollback ? 1 : 0);
          db.exec("COMMIT");
          newlyApplied.push({
            id: m.id,
            name: m.name,
            filePath: m.filePath,
            checksum,
            appliedAt,
            status: "applied",
            hasRollback: m.hasRollback,
            isDestructive: m.isDestructive,
            warnings: m.warnings,
          });
        } catch (err) {
          try {
            db.exec("ROLLBACK");
          } catch {
            // ignore rollback error
          }
          const msg = err instanceof Error ? err.message : String(err);
          throw new Error(`Migration "${m.name}" failed: ${msg}`);
        }
      }
    } finally {
      db.close();
    }

    return {
      applied: newlyApplied,
      inspection: this.inspectSchema(workspaceRoot, files),
    };
  }

  public getTableSample(
    workspaceRoot: string,
    tableName: string,
    limit = 25
  ): DatabaseSamplePayload {
    const safeName = validateSqlIdentifier(tableName);
    const clampedLimit = Math.max(1, Math.min(limit, 50));
    const dbPath = this.getDatabasePath(workspaceRoot);
    if (!existsSync(dbPath)) {
      throw new Error("Database has not been initialized yet.");
    }

    const db = openProjectDb(dbPath);
    try {
      const exists = db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?"
        )
        .get(safeName) as { name: string } | undefined;
      if (!exists) {
        throw new Error(`Table "${safeName}" does not exist.`);
      }

      const countRow = db
        .prepare(`SELECT COUNT(*) as cnt FROM "${safeName}"`)
        .get() as { cnt: number };
      const totalRows = Number(countRow?.cnt ?? 0);

      const rawRows = db
        .prepare(`SELECT * FROM "${safeName}" LIMIT ?`)
        .all(clampedLimit) as Array<Record<string, unknown>>;

      const colInfo = db
        .prepare(`PRAGMA table_info("${safeName}")`)
        .all() as Array<{ name: string }>;
      const columns = colInfo.map((c) => c.name);
      const maskedRows = rawRows.map((row) => maskSensitiveRow(row));

      return {
        tableName: safeName,
        columns,
        rows: maskedRows,
        totalRows,
        truncated: totalRows > clampedLimit,
      };
    } finally {
      db.close();
    }
  }
}
