import {
  PathValidationError,
  validateRelativeFilePath,
} from "../filesystem/pathValidation.js";
import { discoverApiRoutes } from "../fullstack/apiContract.js";
import { discoverMigrationFiles } from "../fullstack/databaseSchema.js";
import {
  isEnvTemplateFile,
  isSecretEnvFile,
  sanitizeProjectEnvMap,
  validateProjectEnv,
} from "../fullstack/envConfig.js";
import type {
  RuntimeAdapterId,
  RuntimeCapabilities,
  RuntimeCompatibilityReport,
  RuntimeConfig,
  RuntimeFileInput,
} from "./contracts.js";

export const SUPPORTED_RUNTIME_CAPABILITIES: readonly RuntimeCapabilities[] = [
  {
    id: "fullstack-react-node",
    name: "Full-Stack React + Node.js Runtime",
    description:
      "Runs a coordinated React/TypeScript frontend and Node.js/TypeScript HTTP API backend in isolated local child processes with a unified /api preview proxy and local SQLite database.",
    supportsHotReload: true,
    supportsTypeScript: true,
    supportsReact: true,
    supportsBackend: true,
    supportsDatabase: true,
    requiresDependencies: false,
  },
  {
    id: "node-api",
    name: "Node.js + TypeScript Backend API Runtime",
    description:
      "Runs a standalone Node.js/TypeScript HTTP API server in an isolated local child process with health checks, structured logs, SQLite support, and API testing.",
    supportsHotReload: true,
    supportsTypeScript: true,
    supportsReact: false,
    supportsBackend: true,
    supportsDatabase: true,
    requiresDependencies: false,
  },
  {
    id: "vite-react",
    name: "React + TypeScript Web Runtime",
    description:
      "Runs Vite-style React, TypeScript, JSX, HTML, and CSS web projects in an isolated local child process with on-the-fly esbuild compilation and live reload.",
    supportsHotReload: true,
    supportsTypeScript: true,
    supportsReact: true,
    supportsBackend: false,
    supportsDatabase: false,
    requiresDependencies: false,
  },
  {
    id: "static-web",
    name: "Static HTML/CSS/JS Runtime",
    description:
      "Serves plain HTML, CSS, and JavaScript web projects on loopback with live reload and browser diagnostic capture.",
    supportsHotReload: true,
    supportsTypeScript: false,
    supportsReact: false,
    supportsBackend: false,
    supportsDatabase: false,
    requiresDependencies: false,
  },
];

const IGNORED_RUNTIME_PREFIXES = [
  ".git/",
  "node_modules/",
  "dist/",
  "dist-gateway/",
  "build/",
  "out/",
  "coverage/",
  ".next/",
  ".vite/",
  ".cache/",
  ".nova-data/",
];

const SUPPORTED_WATCH_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".html",
  ".htm",
  ".css",
  ".json",
  ".sql",
  ".svg",
  ".txt",
]);

const KNOWN_BUILTIN_PACKAGES = new Set([
  "react",
  "react-dom",
  "react/jsx-runtime",
  "react/jsx-dev-runtime",
  "react-dom/client",
]);

const FORBIDDEN_CONFIG_KEYS = new Set([
  "command",
  "cmd",
  "shell",
  "exec",
  "script",
  "env",
  "cwd",
]);

const BACKEND_ENTRY_CANDIDATES = [
  "backend/src/server.ts",
  "backend/src/index.ts",
  "backend/server.ts",
  "backend/index.ts",
  "src/server/index.ts",
  "src/server/server.ts",
  "server/index.ts",
  "server/server.ts",
  "backend/src/server.js",
  "backend/src/index.js",
  "src/server/index.js",
];

const VALID_ADAPTER_IDS = new Set<RuntimeAdapterId>([
  "vite-react",
  "static-web",
  "node-api",
  "fullstack-react-node",
]);

export function isIgnoredRuntimePath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized) return true;
  if (isSecretEnvFile(normalized)) {
    return true;
  }
  for (const prefix of IGNORED_RUNTIME_PREFIXES) {
    if (normalized === prefix.slice(0, -1) || normalized.startsWith(prefix)) {
      return true;
    }
  }
  return false;
}

export function isReloadRelevantPath(filePath: string): boolean {
  if (isIgnoredRuntimePath(filePath)) return false;
  if (isEnvTemplateFile(filePath)) return false;
  const lower = filePath.toLowerCase();
  if (lower === "readme.md" || lower.endsWith(".md")) {
    return false;
  }
  const dotIdx = lower.lastIndexOf(".");
  if (dotIdx === -1) return false;
  return SUPPORTED_WATCH_EXTENSIONS.has(lower.slice(dotIdx));
}

export function isBackendSourcePath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/").replace(/^\/+/, "");
  return (
    normalized.startsWith("backend/") ||
    normalized.startsWith("src/server/") ||
    normalized.startsWith("server/") ||
    normalized.startsWith("shared/") ||
    normalized.startsWith("database/")
  );
}

export function validateRuntimeConfig(
  rawConfig: unknown
): { valid: boolean; config: RuntimeConfig; errors: string[] } {
  const errors: string[] = [];
  if (rawConfig === undefined || rawConfig === null) {
    return { valid: true, config: {}, errors: [] };
  }

  if (typeof rawConfig !== "object" || Array.isArray(rawConfig)) {
    return {
      valid: false,
      config: {},
      errors: ["Runtime configuration must be a plain object."],
    };
  }

  const record = rawConfig as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (FORBIDDEN_CONFIG_KEYS.has(key.toLowerCase())) {
      errors.push(
        `Runtime configuration key "${key}" is not allowed. Arbitrary commands and environment overrides are rejected.`
      );
    }
  }

  const config: RuntimeConfig = {};

  if (record.adapterId !== undefined) {
    if (
      typeof record.adapterId !== "string" ||
      !VALID_ADAPTER_IDS.has(record.adapterId as RuntimeAdapterId)
    ) {
      errors.push(`Unsupported runtime adapter "${String(record.adapterId)}".`);
    } else {
      config.adapterId = record.adapterId as RuntimeAdapterId;
    }
  }

  if (record.mode !== undefined) {
    if (
      record.mode !== "frontend" &&
      record.mode !== "backend" &&
      record.mode !== "fullstack"
    ) {
      errors.push(`Unsupported runtime mode "${String(record.mode)}".`);
    } else {
      config.mode = record.mode;
    }
  }

  if (record.autoReload !== undefined) {
    if (typeof record.autoReload !== "boolean") {
      errors.push("autoReload must be a boolean.");
    } else {
      config.autoReload = record.autoReload;
    }
  }

  if (record.startupTimeoutMs !== undefined) {
    if (
      typeof record.startupTimeoutMs !== "number" ||
      !Number.isFinite(record.startupTimeoutMs) ||
      record.startupTimeoutMs < 500 ||
      record.startupTimeoutMs > 60_000
    ) {
      errors.push("startupTimeoutMs must be a number between 500 and 60000.");
    } else {
      config.startupTimeoutMs = Math.round(record.startupTimeoutMs);
    }
  }

  if (record.port !== undefined) {
    if (
      typeof record.port !== "number" ||
      !Number.isInteger(record.port) ||
      (record.port !== 0 && (record.port < 1024 || record.port > 65535))
    ) {
      errors.push("port must be 0 (ephemeral) or an integer between 1024 and 65535.");
    } else {
      config.port = record.port;
    }
  }

  if (record.backendPort !== undefined) {
    if (
      typeof record.backendPort !== "number" ||
      !Number.isInteger(record.backendPort) ||
      (record.backendPort !== 0 &&
        (record.backendPort < 1024 || record.backendPort > 65535))
    ) {
      errors.push(
        "backendPort must be 0 (ephemeral) or an integer between 1024 and 65535."
      );
    } else {
      config.backendPort = record.backendPort;
    }
  }

  if (record.envVars !== undefined) {
    if (
      typeof record.envVars !== "object" ||
      record.envVars === null ||
      Array.isArray(record.envVars)
    ) {
      errors.push("envVars must be a plain string-to-string object.");
    } else {
      const sanitized = sanitizeProjectEnvMap(
        record.envVars as Record<string, string>
      );
      if (!sanitized.valid) {
        errors.push(...sanitized.errors);
      } else {
        config.envVars = sanitized.envVars;
      }
    }
  }

  return { valid: errors.length === 0, config, errors };
}

function findBackendEntry(byPath: Map<string, RuntimeFileInput>): string | null {
  for (const candidate of BACKEND_ENTRY_CANDIDATES) {
    const file = byPath.get(candidate);
    if (!file) continue;
    // Verify it is actually an HTTP server entry point (or exports startServer / createServer / listens)
    if (
      /createServer|listen\s*\(|startServer|http\.createServer|node:http|express|fastify|hono/i.test(
        file.content
      )
    ) {
      return candidate;
    }
  }
  return null;
}

export function detectProjectRuntime(
  files: readonly RuntimeFileInput[]
): RuntimeCompatibilityReport {
  const issues: string[] = [];
  const warnings: string[] = [];

  if (!files || files.length === 0) {
    return {
      supported: false,
      adapterId: null,
      framework: "Unknown",
      entryPoint: null,
      issues: ["Project has no files to run."],
      warnings: [],
      requiresInstall: false,
    };
  }

  const byPath = new Map<string, RuntimeFileInput>();
  for (const file of files) {
    try {
      const normalized = validateRelativeFilePath(file.path);
      if (isSecretEnvFile(normalized)) {
        issues.push(
          `Forbidden secret file path "${normalized}" cannot be materialized in runtime.`
        );
        continue;
      }
      byPath.set(normalized, { path: normalized, content: file.content });
    } catch (err) {
      const msg =
        err instanceof PathValidationError
          ? err.message
          : `Invalid project file path "${file.path}".`;
      issues.push(msg);
    }
  }

  if (issues.length > 0) {
    return {
      supported: false,
      adapterId: null,
      framework: "Invalid Project",
      entryPoint: null,
      issues,
      warnings,
      requiresInstall: false,
    };
  }

  const normalizedFiles = [...byPath.values()];

  let hasReactOrVite = false;
  let requiresInstall = false;
  const externalDeps: string[] = [];

  const pkgFile = byPath.get("package.json");
  if (pkgFile) {
    try {
      const parsed = JSON.parse(pkgFile.content) as Record<string, unknown>;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        issues.push("package.json must be a valid JSON object.");
      } else {
        const deps = {
          ...(typeof parsed.dependencies === "object" && parsed.dependencies
            ? (parsed.dependencies as Record<string, unknown>)
            : {}),
        };

        for (const depName of Object.keys(deps)) {
          if (depName === "react" || depName === "react-dom") {
            hasReactOrVite = true;
          } else if (!KNOWN_BUILTIN_PACKAGES.has(depName)) {
            externalDeps.push(depName);
          }
        }

        if (externalDeps.length > 0) {
          requiresInstall = true;
          warnings.push(
            `Project lists external packages (${externalDeps.join(", ")}) not pre-bundled in the built-in runtime. Use the Dependencies panel to review and approve installation.`
          );
        }

        const scripts = parsed.scripts as Record<string, unknown> | undefined;
        if (scripts && typeof scripts === "object") {
          for (const hook of ["preinstall", "install", "postinstall", "prepare"]) {
            if (typeof scripts[hook] === "string") {
              warnings.push(
                `package.json defines lifecycle script "${hook}", which NOVA intentionally ignores for security.`
              );
            }
          }
        }
      }
    } catch {
      issues.push("package.json contains invalid JSON.");
    }
  }

  if (issues.length > 0) {
    return {
      supported: false,
      adapterId: null,
      framework: "Invalid Configuration",
      entryPoint: null,
      issues,
      warnings,
      requiresInstall,
    };
  }

  // Detect frontend root (either frontend/index.html or root index.html)
  const frontendIndex = byPath.get("frontend/index.html");
  const rootIndex = byPath.get("index.html");
  const indexHtml = frontendIndex ?? rootIndex ?? null;
  const frontendRoot = frontendIndex ? "frontend" : rootIndex ? "" : null;

  // Detect backend entry point from actual backend files
  const backendEntry = findBackendEntry(byPath);

  // Detect database & auth capabilities from actual files
  const migrations = discoverMigrationFiles(normalizedFiles);
  const hasDatabase =
    migrations.length > 0 ||
    normalizedFiles.some(
      (f) =>
        f.path.startsWith("database/") ||
        /node:sqlite|DatabaseSync|sqlite3|better-sqlite3/i.test(f.content)
    );
  const hasAuth = normalizedFiles.some(
    (f) =>
      /(?:auth|session)/i.test(f.path) ||
      /scrypt|timingSafeEqual|\/api\/auth\/login/i.test(f.content)
  );
  const detectedRoutes = discoverApiRoutes(normalizedFiles);
  const envValidation = validateProjectEnv(normalizedFiles);

  if (!indexHtml && !backendEntry) {
    return {
      supported: false,
      adapterId: null,
      framework: "Non-Web / Missing Entry Point",
      entryPoint: null,
      issues: [
        'Missing required "index.html" (or "frontend/index.html") or Node.js HTTP backend entry point (e.g. "backend/src/server.ts" or "src/server/index.ts").',
      ],
      warnings,
      requiresInstall,
      hasFrontend: false,
      hasBackend: false,
      hasDatabase,
      hasAuth,
      frontendRoot: null,
      backendEntry: null,
      migrationFiles: migrations.map((m) => m.filePath),
      detectedRoutes,
      requiredEnvVars: envValidation.variables,
    };
  }

  // Validate frontend script reference if frontend exists
  let frontendEntryPoint: string | null = null;
  if (indexHtml) {
    const scriptSrcMatch = indexHtml.content.match(
      /<script[^>]+src=["']([^"']+)["']/i
    );
    const rawSrc = scriptSrcMatch?.[1]?.replace(/^\/+/, "") ?? null;
    const resolvedSrc = rawSrc
      ? frontendRoot
        ? `${frontendRoot}/${rawSrc}`
        : rawSrc
      : frontendRoot
      ? `${frontendRoot}/index.html`
      : "index.html";
    frontendEntryPoint = resolvedSrc;

    if (
      rawSrc &&
      !rawSrc.startsWith("http://") &&
      !rawSrc.startsWith("https://") &&
      !byPath.has(resolvedSrc)
    ) {
      issues.push(
        `${indexHtml.path} references script "${scriptSrcMatch?.[1]}", but "${resolvedSrc}" does not exist in the project.`
      );
      return {
        supported: false,
        adapterId: backendEntry ? "fullstack-react-node" : "vite-react",
        framework: backendEntry
          ? "Full-Stack React + Node.js"
          : "React + TypeScript (Vite)",
        entryPoint: resolvedSrc,
        issues,
        warnings,
        requiresInstall,
        hasFrontend: true,
        hasBackend: Boolean(backendEntry),
        hasDatabase,
        hasAuth,
        frontendRoot,
        backendEntry,
        migrationFiles: migrations.map((m) => m.filePath),
        detectedRoutes,
        requiredEnvVars: envValidation.variables,
      };
    }
  }

  // Full-stack: both frontend and backend
  if (indexHtml && backendEntry) {
    return {
      supported: true,
      adapterId: "fullstack-react-node",
      framework: hasDatabase
        ? "Full-Stack React + Node.js + SQLite"
        : "Full-Stack React + Node.js",
      entryPoint: frontendEntryPoint ?? indexHtml.path,
      issues: [],
      warnings,
      requiresInstall,
      hasFrontend: true,
      hasBackend: true,
      hasDatabase,
      hasAuth,
      frontendRoot,
      backendEntry,
      migrationFiles: migrations.map((m) => m.filePath),
      detectedRoutes,
      requiredEnvVars: envValidation.variables,
    };
  }

  // Backend-only Node.js HTTP API
  if (backendEntry) {
    return {
      supported: true,
      adapterId: "node-api",
      framework: hasDatabase
        ? "Node.js + TypeScript API + SQLite"
        : "Node.js + TypeScript HTTP API",
      entryPoint: backendEntry,
      issues: [],
      warnings,
      requiresInstall,
      hasFrontend: false,
      hasBackend: true,
      hasDatabase,
      hasAuth,
      frontendRoot: null,
      backendEntry,
      migrationFiles: migrations.map((m) => m.filePath),
      detectedRoutes,
      requiredEnvVars: envValidation.variables,
    };
  }

  // Frontend-only (Phase 5 behavior preserved identically)
  const hasTsOrJsx = [...byPath.keys()].some(
    (p) => p.endsWith(".tsx") || p.endsWith(".ts") || p.endsWith(".jsx")
  );
  const adapterId: RuntimeAdapterId =
    hasReactOrVite || hasTsOrJsx ? "vite-react" : "static-web";

  return {
    supported: true,
    adapterId,
    framework:
      adapterId === "vite-react"
        ? "React + TypeScript (Vite-compatible)"
        : "Static HTML / CSS / JS",
    entryPoint: frontendEntryPoint ?? "index.html",
    issues: [],
    warnings,
    requiresInstall,
    hasFrontend: true,
    hasBackend: false,
    hasDatabase,
    hasAuth,
    frontendRoot,
    backendEntry: null,
    migrationFiles: migrations.map((m) => m.filePath),
    detectedRoutes,
    requiredEnvVars: envValidation.variables,
  };
}
