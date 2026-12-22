import { existsSync } from "node:fs";
import path from "node:path";
import type {
  DetectedVerificationCheck,
  DiagnosticCategory,
  VerificationCheckKind,
} from "../../src/core/debugging/contracts.js";

export interface ProjectFileEntry {
  path: string;
  content: string;
}

export interface ToolAvailability {
  tscBin?: string | null;
  eslintBin?: string | null;
  vitestBin?: string | null;
  viteBin?: string | null;
}

export function resolveHostToolBins(repoRoot: string = process.cwd()): ToolAvailability {
  const resolveBin = (rel: string): string | null => {
    const candidate = path.resolve(repoRoot, "node_modules", rel);
    return existsSync(candidate) ? candidate : null;
  };
  return {
    tscBin: resolveBin("typescript/bin/tsc"),
    eslintBin: resolveBin("eslint/bin/eslint.js"),
    vitestBin: resolveBin("vitest/vitest.mjs"),
    viteBin: resolveBin("vite/bin/vite.js"),
  };
}

function parsePackageJson(
  files: readonly ProjectFileEntry[]
): {
  scripts: Record<string, string>;
  deps: Record<string, string>;
} {
  const pkg = files.find((f) => f.path === "package.json");
  if (!pkg) return { scripts: {}, deps: {} };
  try {
    const parsed = JSON.parse(pkg.content) as {
      scripts?: Record<string, string>;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    return {
      scripts: parsed.scripts ?? {},
      deps: { ...(parsed.dependencies ?? {}), ...(parsed.devDependencies ?? {}) },
    };
  } catch {
    return { scripts: {}, deps: {} };
  }
}

export function findTestFiles(files: readonly ProjectFileEntry[]): string[] {
  return files
    .map((f) => f.path)
    .filter(
      (p) =>
        /(?:^|\/)(?:__tests__|tests?|spec)\/.*\.(?:[jt]sx?|mjs|cjs)$/.test(p) ||
        /\.(?:test|spec)\.(?:[jt]sx?|mjs|cjs)$/.test(p)
    )
    .sort();
}

export function findMigrationFiles(files: readonly ProjectFileEntry[]): string[] {
  return files
    .map((f) => f.path)
    .filter((p) => /(?:^|\/)migrations\/.*\.sql$/i.test(p))
    .sort();
}

/**
 * Inspects project files and host tool availability to detect runnable
 * verification checks without executing any untrusted code.
 */
export function detectVerificationChecks(
  files: readonly ProjectFileEntry[],
  tools: ToolAvailability = resolveHostToolBins()
): DetectedVerificationCheck[] {
  const checks: DetectedVerificationCheck[] = [];
  const { scripts, deps } = parsePackageJson(files);
  const paths = new Set(files.map((f) => f.path));

  const hasTsFiles = files.some((f) => /\.(?:ts|tsx)$/.test(f.path));
  const hasTsConfig = paths.has("tsconfig.json");
  const hasEslintConfig = files.some((f) =>
    /^(?:eslint\.config\.(?:js|mjs|cjs|ts)|\.eslintrc(?:\.(?:json|js|cjs|yml|yaml))?)$/.test(
      f.path
    )
  );
  const testFiles = findTestFiles(files);
  const nodeTestableFiles = testFiles.filter((p) => /\.(?:js|mjs|cjs)$/.test(p));
  const usesVitest =
    Boolean(deps.vitest) ||
    Boolean(scripts.test && /\bvitest\b/i.test(scripts.test));
  const hasViteConfig = files.some((f) => /^vite\.config\.(?:ts|js|mjs|cjs)$/.test(f.path));
  const hasIndexHtml = paths.has("index.html");
  const migrationFiles = findMigrationFiles(files);
  const jsEntryFiles = files
    .map((f) => f.path)
    .filter((p) => /^(?:server|backend|src)\/.*\.(?:js|mjs|cjs)$/.test(p));

  // 1. TypeScript typecheck
  if (hasTsConfig || hasTsFiles) {
    const available = Boolean(tools.tscBin);
    checks.push({
      id: "typecheck",
      kind: "typecheck",
      label: "TypeScript Typecheck",
      description: hasTsConfig
        ? "Run tsc --noEmit against tsconfig.json"
        : "Run tsc --noEmit against project TypeScript files",
      available,
      reasonUnavailable: available ? undefined : "TypeScript compiler (tsc) is not installed on gateway host.",
      commandPreview: "tsc --noEmit",
      estimatedTimeoutMs: 30_000,
    });
  }

  // 2. ESLint
  if (hasEslintConfig) {
    const available = Boolean(tools.eslintBin);
    checks.push({
      id: "lint",
      kind: "lint",
      label: "ESLint",
      description: "Run static lint checks using the project ESLint configuration",
      available,
      reasonUnavailable: available ? undefined : "ESLint binary is not available on gateway host.",
      commandPreview: "eslint .",
      estimatedTimeoutMs: 30_000,
    });
  }

  // 3. Automated Tests (Vitest or Node built-in test runner)
  if (testFiles.length > 0) {
    if (usesVitest) {
      const available = Boolean(tools.vitestBin);
      checks.push({
        id: "test",
        kind: "test",
        label: "Automated Tests (Vitest)",
        description: `Run ${testFiles.length} test file(s) with Vitest`,
        available,
        reasonUnavailable: available ? undefined : "Vitest binary is not available on gateway host.",
        commandPreview: "vitest run",
        estimatedTimeoutMs: 45_000,
      });
    } else if (nodeTestableFiles.length > 0) {
      checks.push({
        id: "test",
        kind: "test",
        label: "Automated Tests (Node Test Runner)",
        description: `Run ${nodeTestableFiles.length} test file(s) with node --test`,
        available: true,
        commandPreview: `node --test ${nodeTestableFiles.slice(0, 3).join(" ")}`,
        estimatedTimeoutMs: 30_000,
      });
    } else {
      checks.push({
        id: "test",
        kind: "test",
        label: "Automated Tests",
        description: `Found ${testFiles.length} TypeScript test file(s)`,
        available: Boolean(tools.vitestBin),
        reasonUnavailable: tools.vitestBin
          ? undefined
          : "TypeScript test files require Vitest on gateway host.",
        commandPreview: "vitest run",
        estimatedTimeoutMs: 45_000,
      });
    }
  }

  // 4. Database Migrations check (SQLite in-memory dry run)
  if (migrationFiles.length > 0) {
    checks.push({
      id: "db_migration",
      kind: "db_migration",
      label: "Database Migrations",
      description: `Validate ${migrationFiles.length} SQL migration file(s) in an isolated in-memory SQLite database`,
      available: true,
      commandPreview: "sqlite :memory: apply migrations",
      estimatedTimeoutMs: 15_000,
    });
  }

  // 5. Runtime / Syntax check for Node JS/MJS backend entries
  if (jsEntryFiles.length > 0) {
    checks.push({
      id: "runtime_startup",
      kind: "runtime_startup",
      label: "Node Entry Syntax Check",
      description: `Verify syntax of ${jsEntryFiles.length} Node/JS source file(s) with node --check`,
      available: true,
      commandPreview: `node --check ${jsEntryFiles[0]}`,
      estimatedTimeoutMs: 15_000,
    });
  }

  // 6. Vite Production Build check
  if (hasViteConfig || (hasIndexHtml && hasTsFiles)) {
    const available = Boolean(tools.viteBin);
    checks.push({
      id: "build",
      kind: "build",
      label: "Production Build",
      description: "Run isolated Vite production build verification",
      available,
      reasonUnavailable: available ? undefined : "Vite binary is not available on gateway host.",
      commandPreview: "vite build",
      estimatedTimeoutMs: 60_000,
    });
  }

  return checks;
}

/**
 * Selects which detected checks are most relevant given changed file paths
 * and/or active diagnostic categories.
 */
export function selectRelevantChecks(
  detected: readonly DetectedVerificationCheck[],
  options: {
    mode: "relevant" | "all" | "selected" | "failed_only";
    selectedIds?: readonly string[];
    changedFiles?: readonly string[];
    diagnosticCategories?: readonly DiagnosticCategory[];
    previousFailedCheckIds?: readonly string[];
  }
): DetectedVerificationCheck[] {
  const available = detected.filter((c) => c.available);
  if (available.length === 0) return [];

  if (options.mode === "all") {
    return available;
  }

  if (options.mode === "selected" && options.selectedIds?.length) {
    const wanted = new Set(options.selectedIds);
    return available.filter((c) => wanted.has(c.id));
  }

  if (options.mode === "failed_only" && options.previousFailedCheckIds?.length) {
    const failed = new Set(options.previousFailedCheckIds);
    return available.filter((c) => failed.has(c.id));
  }

  // mode === "relevant"
  const wantedKinds = new Set<VerificationCheckKind>();
  const changed = options.changedFiles ?? [];
  const categories = options.diagnosticCategories ?? [];

  for (const file of changed) {
    if (/\.sql$/i.test(file)) wantedKinds.add("db_migration");
    if (/\.(?:ts|tsx)$/.test(file)) {
      wantedKinds.add("typecheck");
      wantedKinds.add("test");
      wantedKinds.add("lint");
    }
    if (/\.(?:js|mjs|cjs)$/.test(file)) {
      wantedKinds.add("runtime_startup");
      wantedKinds.add("test");
      wantedKinds.add("lint");
    }
    if (/\.(?:test|spec)\./.test(file)) {
      wantedKinds.add("test");
    }
    if (/^(?:index\.html|vite\.config\.|package\.json)/.test(file)) {
      wantedKinds.add("build");
    }
  }

  for (const cat of categories) {
    if (cat === "typescript") wantedKinds.add("typecheck");
    if (cat === "lint") wantedKinds.add("lint");
    if (cat === "test") wantedKinds.add("test");
    if (cat === "database" || cat === "migration") wantedKinds.add("db_migration");
    if (cat === "build" || cat === "vite" || cat === "production_build") wantedKinds.add("build");
    if (cat === "runtime" || cat === "api" || cat === "preview") {
      wantedKinds.add("runtime_startup");
      wantedKinds.add("test");
    }
  }

  if (wantedKinds.size === 0) {
    // Default relevant set: fast checks first (typecheck, lint, test, db_migration, runtime_startup)
    return available.filter((c) => c.kind !== "build" || available.length === 1);
  }

  const matched = available.filter((c) => wantedKinds.has(c.kind));
  return matched.length > 0 ? matched : available;
}
