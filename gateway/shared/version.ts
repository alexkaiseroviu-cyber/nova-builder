import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FALLBACK_VERSION = "0.1.0";

/**
 * Reads the NOVA BUILDER version once from the repository/package root
 * package.json. Works from gateway/*.ts via tsx and from the compiled
 * dist-gateway/gateway/*.js output (different directory depths).
 */
function readNovaBuilderVersion(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 6; depth++) {
    const candidate = path.join(dir, "package.json");
    if (existsSync(candidate)) {
      try {
        const pkg = JSON.parse(readFileSync(candidate, "utf8")) as {
          name?: unknown;
          version?: unknown;
        };
        if (pkg.name === "nova-builder" && typeof pkg.version === "string") {
          return pkg.version;
        }
      } catch {
        // Ignore unreadable/invalid package.json and keep walking upward.
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return FALLBACK_VERSION;
}

export const NOVA_BUILDER_VERSION: string = readNovaBuilderVersion();
