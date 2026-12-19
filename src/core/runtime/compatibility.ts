import {
  PathValidationError,
  validateRelativeFilePath,
} from "../filesystem/pathValidation.js";
import type {
  RuntimeAdapterId,
  RuntimeCapabilities,
  RuntimeCompatibilityReport,
  RuntimeConfig,
  RuntimeFileInput,
} from "./contracts.js";

export const SUPPORTED_RUNTIME_CAPABILITIES: readonly RuntimeCapabilities[] = [
  {
    id: "vite-react",
    name: "React + TypeScript Web Runtime",
    description:
      "Runs Vite-style React, TypeScript, JSX, HTML, and CSS web projects in an isolated local child process with on-the-fly esbuild compilation and live reload.",
    supportsHotReload: true,
    supportsTypeScript: true,
    supportsReact: true,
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

export function isIgnoredRuntimePath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized) return true;
  if (normalized.startsWith(".env") || normalized.includes("/.env")) {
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
  const lower = filePath.toLowerCase();
  if (lower === "readme.md" || lower.endsWith(".md")) {
    return false;
  }
  const dotIdx = lower.lastIndexOf(".");
  if (dotIdx === -1) return false;
  return SUPPORTED_WATCH_EXTENSIONS.has(lower.slice(dotIdx));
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
    if (record.adapterId !== "vite-react" && record.adapterId !== "static-web") {
      errors.push(`Unsupported runtime adapter "${String(record.adapterId)}".`);
    } else {
      config.adapterId = record.adapterId;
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

  return { valid: errors.length === 0, config, errors };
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
      if (normalized.startsWith(".env") || normalized.includes("/.env")) {
        issues.push(`Forbidden secret file path "${normalized}" cannot be materialized in runtime.`);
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

  const indexHtml = byPath.get("index.html");
  if (!indexHtml) {
    return {
      supported: false,
      adapterId: null,
      framework: "Non-Web / Missing index.html",
      entryPoint: null,
      issues: [
        'Missing required "index.html" entry point. Phase 5 currently supports browser web apps (React/Vite/TS/JS/HTML/CSS). CLI-only and backend-only projects are not yet supported.',
      ],
      warnings,
      requiresInstall: false,
    };
  }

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
            `Project lists external packages (${externalDeps.join(", ")}) not pre-bundled in the built-in runtime. NOVA does not silently run npm install.`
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
      entryPoint: "index.html",
      issues,
      warnings,
      requiresInstall,
    };
  }

  const hasTsOrJsx = [...byPath.keys()].some(
    (p) =>
      p.endsWith(".tsx") ||
      p.endsWith(".ts") ||
      p.endsWith(".jsx")
  );

  const adapterId: RuntimeAdapterId =
    hasReactOrVite || hasTsOrJsx ? "vite-react" : "static-web";

  // Verify any module script referenced in index.html exists if it is a local path
  const scriptSrcMatch = indexHtml.content.match(
    /<script[^>]+src=["']([^"']+)["']/i
  );
  const entryPoint = scriptSrcMatch?.[1]
    ? scriptSrcMatch[1].replace(/^\/+/, "")
    : "index.html";

  if (
    scriptSrcMatch?.[1] &&
    !scriptSrcMatch[1].startsWith("http://") &&
    !scriptSrcMatch[1].startsWith("https://") &&
    !byPath.has(entryPoint)
  ) {
    issues.push(
      `index.html references script "${scriptSrcMatch[1]}", but "${entryPoint}" does not exist in the project.`
    );
    return {
      supported: false,
      adapterId,
      framework: adapterId === "vite-react" ? "React + TypeScript (Vite)" : "Static Web",
      entryPoint,
      issues,
      warnings,
      requiresInstall,
    };
  }

  return {
    supported: true,
    adapterId,
    framework:
      adapterId === "vite-react"
        ? "React + TypeScript (Vite-compatible)"
        : "Static HTML / CSS / JS",
    entryPoint,
    issues: [],
    warnings,
    requiresInstall,
  };
}
