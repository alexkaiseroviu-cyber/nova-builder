import type { RuntimeFileInput } from "../runtime/contracts.js";

export interface MigrationFileDescriptor {
  id: string;
  name: string;
  filePath: string;
  sql: string;
  downSql: string | null;
  hasRollback: boolean;
  isDestructive: boolean;
  warnings: string[];
}

const DESTRUCTIVE_PATTERNS: ReadonlyArray<{ pattern: RegExp; warning: string }> = [
  {
    pattern: /\bDROP\s+TABLE\b/i,
    warning: "Contains DROP TABLE, which permanently removes table data.",
  },
  {
    pattern: /\bDROP\s+COLUMN\b/i,
    warning: "Contains DROP COLUMN, which permanently removes column data.",
  },
  {
    pattern: /\bTRUNCATE\s+TABLE\b/i,
    warning: "Contains TRUNCATE TABLE, which deletes all rows.",
  },
  {
    pattern: /\bDELETE\s+FROM\s+[A-Za-z0-9_"`[]\]+\s*(?:;|$)/i,
    warning: "Contains DELETE FROM without a WHERE clause.",
  },
];

export function analyzeMigrationSql(sql: string): {
  isDestructive: boolean;
  warnings: string[];
  downSql: string | null;
  upSql: string;
} {
  const downMarker = /^\s*--\s*@down\b.*$/im;
  const downMatch = sql.match(downMarker);
  let upSql = sql;
  let downSql: string | null = null;

  if (downMatch && downMatch.index !== undefined) {
    upSql = sql.slice(0, downMatch.index).trim();
    const afterDown = sql.slice(downMatch.index + downMatch[0].length).trim();
    downSql = afterDown.length > 0 ? afterDown : null;
  }

  // Strip SQL single-line comments before checking destructive statements
  const uncommentedUp = upSql.replace(/--[^\n]*/g, "");
  const warnings: string[] = [];

  for (const check of DESTRUCTIVE_PATTERNS) {
    if (check.pattern.test(uncommentedUp)) {
      warnings.push(check.warning);
    }
  }

  return {
    isDestructive: warnings.length > 0,
    warnings,
    upSql,
    downSql,
  };
}

export function discoverMigrationFiles(
  files: readonly RuntimeFileInput[]
): MigrationFileDescriptor[] {
  const migrationFiles = files
    .filter(
      (f) =>
        (f.path.startsWith("database/migrations/") ||
          f.path.startsWith("db/migrations/")) &&
        f.path.toLowerCase().endsWith(".sql")
    )
    .sort((a, b) => a.path.localeCompare(b.path));

  return migrationFiles.map((file) => {
    const baseName = file.path.split("/").pop() ?? file.path;
    const id = baseName.replace(/\.sql$/i, "");
    const analysis = analyzeMigrationSql(file.content);

    return {
      id,
      name: baseName,
      filePath: file.path,
      sql: analysis.upSql,
      downSql: analysis.downSql,
      hasRollback: analysis.downSql !== null,
      isDestructive: analysis.isDestructive,
      warnings: analysis.warnings,
    };
  });
}

export function validateSqlIdentifier(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name)) {
    throw new Error(`Invalid SQL identifier "${name}".`);
  }
  return name;
}

const SENSITIVE_COLUMN_PATTERN =
  /(password|passwd|hash|secret|token|salt|credential|private)/i;

export function maskSensitiveRow(
  row: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [col, val] of Object.entries(row)) {
    if (SENSITIVE_COLUMN_PATTERN.test(col) && val !== null && val !== undefined) {
      out[col] = "[REDACTED]";
    } else {
      out[col] = val;
    }
  }
  return out;
}
