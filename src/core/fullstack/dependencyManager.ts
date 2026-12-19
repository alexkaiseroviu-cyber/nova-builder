import type {
  DependencyInstallPlan,
  DependencySpec,
  RuntimeFileInput,
} from "../runtime/contracts.js";

// Strict npm package name regex (scoped or unscoped, no traversal, no shell chars, no flags)
const NPM_PACKAGE_NAME_REGEX =
  /^(?:@[a-z0-9][a-z0-9._-]{0,63}\/)?[a-z0-9][a-z0-9._-]{0,127}$/;

// Safe semver range characters only (no URLs, file:, git+, shell metacharacters)
const SAFE_VERSION_RANGE_REGEX =
  /^(?:latest|[~^>=<*0-9][0-9A-Za-z._\-+~^>=<| ]{0,47})$/;

const PREBUNDLED_OR_BUILTIN_PACKAGES = new Set([
  "react",
  "react-dom",
  "react/jsx-runtime",
  "react-dom/client",
]);

export function validateNpmPackageName(name: string): {
  valid: boolean;
  reason?: string;
} {
  const trimmed = name.trim();
  if (!trimmed) {
    return { valid: false, reason: "Package name cannot be empty." };
  }
  if (trimmed.startsWith("-") || trimmed.startsWith(".") || trimmed.includes("..")) {
    return {
      valid: false,
      reason: `Package name "${trimmed}" contains forbidden leading or traversal characters.`,
    };
  }
  if (
    /^(?:file:|git\+|https?:|ssh:|link:|workspace:|portal:)/i.test(trimmed)
  ) {
    return {
      valid: false,
      reason: `Package specifier "${trimmed}" uses a disallowed protocol.`,
    };
  }
  if (!NPM_PACKAGE_NAME_REGEX.test(trimmed)) {
    return {
      valid: false,
      reason: `Package name "${trimmed}" is not a valid npm package identifier.`,
    };
  }
  return { valid: true };
}

export function validateNpmVersionRange(version: string): {
  valid: boolean;
  reason?: string;
} {
  const trimmed = version.trim();
  if (!trimmed) {
    return { valid: false, reason: "Version range cannot be empty." };
  }
  if (
    /^(?:file:|git\+|https?:|ssh:|link:|github:|npm:)/i.test(trimmed) ||
    /[;&|`$\\<>\n\r]/.test(trimmed)
  ) {
    return {
      valid: false,
      reason: `Version range "${trimmed}" contains disallowed protocol or shell characters.`,
    };
  }
  if (!SAFE_VERSION_RANGE_REGEX.test(trimmed)) {
    return {
      valid: false,
      reason: `Version range "${trimmed}" is not a valid semver range.`,
    };
  }
  return { valid: true };
}

export function buildDependencyInstallPlan(
  projectId: string,
  files: readonly RuntimeFileInput[],
  installedPackageNames: ReadonlySet<string> = new Set()
): DependencyInstallPlan {
  const packages: DependencySpec[] = [];
  const warnings: string[] = [];

  const pkgFile = files.find((f) => f.path === "package.json");
  if (!pkgFile) {
    return {
      projectId,
      packageManager: "npm",
      packages: [],
      warnings: ["No package.json found in project."],
      lifecycleScriptsBlocked: true,
      requiresApproval: false,
    };
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(pkgFile.content) as Record<string, unknown>;
  } catch {
    return {
      projectId,
      packageManager: "npm",
      packages: [],
      warnings: ["package.json contains invalid JSON."],
      lifecycleScriptsBlocked: true,
      requiresApproval: false,
    };
  }

  const sections: Array<"dependencies" | "devDependencies"> = [
    "dependencies",
    "devDependencies",
  ];

  for (const section of sections) {
    const rawSection = parsed[section];
    if (!rawSection || typeof rawSection !== "object" || Array.isArray(rawSection)) {
      continue;
    }

    for (const [name, rawVer] of Object.entries(
      rawSection as Record<string, unknown>
    )) {
      const version = typeof rawVer === "string" ? rawVer.trim() : "";
      const nameCheck = validateNpmPackageName(name);
      const verCheck = validateNpmVersionRange(version);

      if (!nameCheck.valid) {
        warnings.push(nameCheck.reason ?? `Invalid package "${name}".`);
        continue;
      }
      if (!verCheck.valid) {
        warnings.push(verCheck.reason ?? `Invalid version for "${name}".`);
        continue;
      }

      const alreadyInstalled =
        installedPackageNames.has(name) ||
        PREBUNDLED_OR_BUILTIN_PACKAGES.has(name);

      packages.push({
        name,
        version,
        section,
        reason: PREBUNDLED_OR_BUILTIN_PACKAGES.has(name)
          ? "Pre-bundled in NOVA built-in runtime."
          : `Declared in package.json (${section}).`,
        alreadyInstalled,
      });
    }
  }

  const scripts = parsed.scripts as Record<string, unknown> | undefined;
  if (scripts && typeof scripts === "object") {
    for (const hook of ["preinstall", "install", "postinstall", "prepare"]) {
      if (typeof scripts[hook] === "string") {
        warnings.push(
          `Lifecycle script "${hook}" will NOT be executed (--ignore-scripts enforced by default).`
        );
      }
    }
  }

  const pendingInstall = packages.filter((p) => !p.alreadyInstalled);
  if (pendingInstall.length > 0) {
    warnings.push(
      "Installing third-party npm packages executes code from external registries when imported. User approval does not make untrusted packages completely safe."
    );
  }

  return {
    projectId,
    packageManager: "npm",
    packages,
    warnings,
    lifecycleScriptsBlocked: true,
    requiresApproval: pendingInstall.length > 0,
  };
}
