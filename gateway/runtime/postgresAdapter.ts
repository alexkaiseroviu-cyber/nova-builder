import { createHash } from "node:crypto";
import pg from "pg";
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
  DatabaseTableInfo,
  MigrationPreview,
  MigrationRecord,
  RuntimeFileInput,
} from "../../src/core/runtime/contracts.js";
import { redactSecrets } from "../env.js";

export interface PostgresQueryResult {
  rows: Record<string, unknown>[];
  rowCount?: number | null;
}

export interface PostgresClientLike {
  query(sql: string, params?: unknown[]): Promise<PostgresQueryResult>;
  release(): void;
}

export interface PostgresPoolLike {
  connect(): Promise<PostgresClientLike>;
  query(sql: string, params?: unknown[]): Promise<PostgresQueryResult>;
  end(): Promise<void>;
}

export interface PostgresConnectionValidation {
  valid: boolean;
  maskedTarget: string;
  issues: string[];
  warnings: string[];
}

export interface PostgresHealthResult {
  ok: boolean;
  engine: "postgresql";
  maskedTarget: string;
  serverVersion: string | null;
  databaseName: string | null;
  error: string | null;
}

const SQLITE_INCOMPATIBLE_PATTERNS: readonly { pattern: RegExp; reason: string }[] = [
  {
    pattern: /\bAUTOINCREMENT\b/i,
    reason:
      "SQLite AUTOINCREMENT is not valid in PostgreSQL (use GENERATED ALWAYS AS IDENTITY or SERIAL).",
  },
  {
    pattern: /\bPRAGMA\s+/i,
    reason: "SQLite PRAGMA statements are not supported in PostgreSQL.",
  },
  {
    pattern: /\bWITHOUT\s+ROWID\b/i,
    reason: "SQLite WITHOUT ROWID is not supported in PostgreSQL.",
  },
  {
    pattern: /\bsqlite_master\b/i,
    reason:
      "sqlite_master is SQLite-specific; PostgreSQL uses information_schema or pg_catalog.",
  },
];

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

/**
 * Detects SQLite-only SQL constructs without silently rewriting user SQL.
 */
export function detectPostgresSqlIncompatibilities(sql: string): string[] {
  const findings: string[] = [];
  for (const rule of SQLITE_INCOMPATIBLE_PATTERNS) {
    if (rule.pattern.test(sql)) {
      findings.push(rule.reason);
    }
  }
  return findings;
}

export function validatePostgresConnectionString(
  rawUrl: string | undefined | null
): PostgresConnectionValidation {
  const issues: string[] = [];
  const warnings: string[] = [];
  if (!rawUrl || !rawUrl.trim()) {
    return {
      valid: false,
      maskedTarget: "not configured",
      issues: ["PostgreSQL connection string (DATABASE_URL) is not configured."],
      warnings,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return {
      valid: false,
      maskedTarget: "invalid URL",
      issues: ["DATABASE_URL is not a valid URL."],
      warnings,
    };
  }

  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    issues.push(
      `Unsupported protocol "${parsed.protocol}". Expected postgres:// or postgresql://.`
    );
  }
  if (!parsed.hostname) {
    issues.push("PostgreSQL hostname is missing.");
  }
  const dbName = parsed.pathname.replace(/^\//, "");
  if (!dbName) {
    warnings.push("No database name specified in connection URL path.");
  }
  if (
    parsed.hostname !== "localhost" &&
    parsed.hostname !== "127.0.0.1" &&
    !parsed.searchParams.get("sslmode")
  ) {
    warnings.push(
      "Remote PostgreSQL host without explicit sslmode parameter (consider ?sslmode=require)."
    );
  }

  const portPart = parsed.port ? `:${parsed.port}` : ":5432";
  const maskedTarget = `${parsed.protocol}//${parsed.hostname}${portPart}/${dbName || "(default)"}`;

  return {
    valid: issues.length === 0,
    maskedTarget,
    issues,
    warnings,
  };
}

export class PostgresDatabaseAdapter {
  public readonly kind = "postgresql" as const;
  private readonly poolFactory: (connectionString: string) => PostgresPoolLike;

  constructor(poolFactory?: (connectionString: string) => PostgresPoolLike) {
    this.poolFactory =
      poolFactory ??
      ((connectionString: string) =>
        new pg.Pool({
          connectionString,
          max: 4,
          connectionTimeoutMillis: 5_000,
          idleTimeoutMillis: 10_000,
          statement_timeout: 15_000,
        }));
  }

  private async withPool<T>(
    connectionString: string,
    fn: (pool: PostgresPoolLike) => Promise<T>
  ): Promise<T> {
    const validation = validatePostgresConnectionString(connectionString);
    if (!validation.valid) {
      throw new Error(validation.issues.join(" "));
    }
    const pool = this.poolFactory(connectionString);
    try {
      return await fn(pool);
    } finally {
      await pool.end().catch(() => undefined);
    }
  }

  private async ensureMigrationsTable(client: PostgresClientLike): Promise<void> {
    await client.query(`
      CREATE TABLE IF NOT EXISTS _nova_migrations (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        checksum TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        has_down_sql BOOLEAN NOT NULL DEFAULT FALSE
      );
    `);
  }

  public async checkHealth(
    connectionString: string
  ): Promise<PostgresHealthResult> {
    const validation = validatePostgresConnectionString(connectionString);
    if (!validation.valid) {
      return {
        ok: false,
        engine: "postgresql",
        maskedTarget: validation.maskedTarget,
        serverVersion: null,
        databaseName: null,
        error: validation.issues.join(" "),
      };
    }

    try {
      return await this.withPool(connectionString, async (pool) => {
        const res = await pool.query(
          "SELECT version() AS version, current_database() AS db_name"
        );
        const row = res.rows[0] ?? {};
        return {
          ok: true,
          engine: "postgresql",
          maskedTarget: validation.maskedTarget,
          serverVersion:
            typeof row.version === "string"
              ? (row.version.split(",")[0] ?? row.version)
              : null,
          databaseName: typeof row.db_name === "string" ? row.db_name : null,
          error: null,
        };
      });
    } catch (err) {
      return {
        ok: false,
        engine: "postgresql",
        maskedTarget: validation.maskedTarget,
        serverVersion: null,
        databaseName: null,
        error: redactSecrets(
          err instanceof Error ? err.message : String(err),
          process.env,
          [connectionString]
        ),
      };
    }
  }

  public async previewMigrations(
    connectionString: string,
    files: readonly RuntimeFileInput[]
  ): Promise<
    MigrationPreview & { incompatibilities: { id: string; reasons: string[] }[] }
  > {
    const discovered = discoverMigrationFiles(files);
    const incompatibilities: { id: string; reasons: string[] }[] = [];
    for (const mig of discovered) {
      const reasons = detectPostgresSqlIncompatibilities(mig.sql);
      if (reasons.length > 0) {
        incompatibilities.push({ id: mig.id, reasons });
      }
    }

    return this.withPool(connectionString, async (pool) => {
      const client = await pool.connect();
      try {
        await this.ensureMigrationsTable(client);
        const appliedRes = await client.query(
          "SELECT id, name, checksum, applied_at, has_down_sql FROM _nova_migrations ORDER BY id ASC"
        );
        const appliedMap = new Map(
          appliedRes.rows.map((r) => [String(r.id), r])
        );

        const applied: MigrationRecord[] = [];
        const pending: MigrationRecord[] = [];
        const warnings: string[] = [];

        for (const m of discovered) {
          const existing = appliedMap.get(m.id);
          if (existing) {
            applied.push({
              id: m.id,
              name: m.name,
              filePath: m.filePath,
              checksum: String(existing.checksum),
              appliedAt:
                existing.applied_at instanceof Date
                  ? existing.applied_at.toISOString()
                  : String(existing.applied_at),
              status: "applied",
              hasRollback: m.hasRollback,
              isDestructive: m.isDestructive,
              warnings: m.warnings,
            });
          } else {
            pending.push({
              id: m.id,
              name: m.name,
              filePath: m.filePath,
              checksum: sha256(m.sql),
              appliedAt: null,
              status: "pending",
              hasRollback: m.hasRollback,
              isDestructive: m.isDestructive,
              warnings: m.warnings,
            });
            if (m.isDestructive) {
              warnings.push(
                `Migration "${m.name}" contains destructive SQL (DROP/TRUNCATE/DELETE without WHERE).`
              );
            }
          }
        }

        return {
          pending,
          applied,
          hasDestructiveChanges: pending.some((m) => m.isDestructive),
          warnings,
          incompatibilities,
        };
      } finally {
        client.release();
      }
    });
  }

  public async applyMigrations(
    connectionString: string,
    files: readonly RuntimeFileInput[],
    options?: { confirmDestructive?: boolean }
  ): Promise<{
    applied: MigrationRecord[];
    inspection: DatabaseInspectionPayload;
  }> {
    const discovered = discoverMigrationFiles(files);

    for (const mig of discovered) {
      const issues = detectPostgresSqlIncompatibilities(mig.sql);
      if (issues.length > 0) {
        throw new Error(
          `Migration "${mig.name}" contains SQLite-only SQL incompatible with PostgreSQL: ${issues.join(" ")}`
        );
      }
    }

    const appliedNow = await this.withPool(connectionString, async (pool) => {
      const client = await pool.connect();
      try {
        await this.ensureMigrationsTable(client);
        const appliedRes = await client.query("SELECT id FROM _nova_migrations");
        const appliedSet = new Set(appliedRes.rows.map((r) => String(r.id)));
        const pending = discovered.filter((m) => !appliedSet.has(m.id));

        const hasDestructive = pending.some((m) => m.isDestructive);
        if (hasDestructive && !options?.confirmDestructive) {
          throw new Error(
            "Pending PostgreSQL migrations contain destructive SQL. Pass confirmDestructive: true after user review."
          );
        }

        const results: MigrationRecord[] = [];
        for (const mig of pending) {
          const checksum = sha256(mig.sql);
          const appliedAt = new Date().toISOString();
          await client.query("BEGIN");
          try {
            await client.query(mig.sql);
            await client.query(
              "INSERT INTO _nova_migrations (id, name, checksum, applied_at, has_down_sql) VALUES ($1, $2, $3, $4, $5)",
              [mig.id, mig.name, checksum, appliedAt, mig.hasRollback]
            );
            await client.query("COMMIT");
            results.push({
              id: mig.id,
              name: mig.name,
              filePath: mig.filePath,
              checksum,
              appliedAt,
              status: "applied",
              hasRollback: mig.hasRollback,
              isDestructive: mig.isDestructive,
              warnings: mig.warnings,
            });
          } catch (err) {
            await client.query("ROLLBACK");
            throw new Error(
              `PostgreSQL migration "${mig.name}" failed and was rolled back: ${redactSecrets(
                err instanceof Error ? err.message : String(err),
                process.env,
                [connectionString]
              )}`
            );
          }
        }
        return results;
      } finally {
        client.release();
      }
    });

    const inspection = await this.inspectSchema(connectionString, files);
    return { applied: appliedNow, inspection };
  }

  public async inspectSchema(
    connectionString: string,
    files: readonly RuntimeFileInput[]
  ): Promise<DatabaseInspectionPayload> {
    const validation = validatePostgresConnectionString(connectionString);
    const discovered = discoverMigrationFiles(files);

    return this.withPool(connectionString, async (pool) => {
      const client = await pool.connect();
      try {
        await this.ensureMigrationsTable(client);

        const tablesRes = await client.query(`
          SELECT table_name
          FROM information_schema.tables
          WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
            AND table_name <> '_nova_migrations'
          ORDER BY table_name ASC
        `);

        const tables: DatabaseTableInfo[] = [];
        for (const row of tablesRes.rows) {
          const tableName = String(row.table_name);
          const colsRes = await client.query(
            `SELECT column_name, data_type, is_nullable, column_default
             FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = $1
             ORDER BY ordinal_position ASC`,
            [tableName]
          );
          const columns: DatabaseColumnInfo[] = colsRes.rows.map((c) => ({
            name: String(c.column_name),
            type: String(c.data_type),
            notNull: String(c.is_nullable) === "NO",
            defaultValue: c.column_default ? String(c.column_default) : null,
            primaryKey: false,
          }));

          const idxRes = await client.query(
            `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1`,
            [tableName]
          );
          const indexes: DatabaseIndexInfo[] = idxRes.rows.map((i) => ({
            name: String(i.indexname),
            unique: String(i.indexdef ?? "").toUpperCase().includes("UNIQUE"),
            columns: [],
          }));

          const foreignKeys: DatabaseForeignKeyInfo[] = [];
          let rowCount = 0;
          try {
            const safeIdent = validateSqlIdentifier(tableName);
            const cntRes = await client.query(
              `SELECT COUNT(*)::int AS cnt FROM "${safeIdent}"`
            );
            rowCount = Number(cntRes.rows[0]?.cnt ?? 0);
          } catch {
            rowCount = 0;
          }

          tables.push({
            name: tableName,
            rowCount,
            columns,
            indexes,
            foreignKeys,
          });
        }

        const appliedRes = await client.query(
          "SELECT id, name, checksum, applied_at, has_down_sql FROM _nova_migrations ORDER BY id ASC"
        );
        const appliedMap = new Map(
          appliedRes.rows.map((r) => [String(r.id), r])
        );
        const migrations: MigrationRecord[] = discovered.map((m) => {
          const hit = appliedMap.get(m.id);
          return {
            id: m.id,
            name: m.name,
            filePath: m.filePath,
            checksum: hit ? String(hit.checksum) : sha256(m.sql),
            appliedAt: hit
              ? hit.applied_at instanceof Date
                ? hit.applied_at.toISOString()
                : String(hit.applied_at)
              : null,
            status: hit ? "applied" : "pending",
            hasRollback: m.hasRollback,
            isDestructive: m.isDestructive,
            warnings: m.warnings,
          };
        });

        const appliedCount = migrations.filter((m) => m.status === "applied").length;
        const pendingCount = migrations.filter((m) => m.status === "pending").length;

        return {
          status: {
            adapter: "postgresql",
            connected: true,
            databaseFile: validation.maskedTarget,
            tableCount: tables.length,
            appliedMigrations: appliedCount,
            pendingMigrations: pendingCount,
          },
          tables,
          migrations,
        };
      } finally {
        client.release();
      }
    });
  }

  public async getTableSample(
    connectionString: string,
    tableName: string,
    limit = 20
  ): Promise<DatabaseSamplePayload> {
    const safeTable = validateSqlIdentifier(tableName);
    const bounded = Math.max(1, Math.min(50, Math.floor(limit)));
    return this.withPool(connectionString, async (pool) => {
      const cntRes = await pool.query(`SELECT COUNT(*)::int AS cnt FROM "${safeTable}"`);
      const totalRows = Number(cntRes.rows[0]?.cnt ?? 0);
      const res = await pool.query(
        `SELECT * FROM "${safeTable}" LIMIT $1`,
        [bounded]
      );
      const masked = res.rows.map((row) => maskSensitiveRow(row));
      const columns = masked.length > 0 ? Object.keys(masked[0]!) : [];
      return {
        tableName: safeTable,
        columns,
        rows: masked,
        totalRows,
        truncated: totalRows > masked.length,
      };
    });
  }
}
