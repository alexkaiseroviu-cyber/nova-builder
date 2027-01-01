import { NOVA_PLUGIN_SDK_VERSION, NovaSdkError } from "./types";

interface Semver {
  major: number;
  minor: number;
  patch: number;
}

const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)/;

function parse(version: string): Semver | null {
  const m = SEMVER_RE.exec(version.trim());
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) };
}

function compare(a: Semver, b: Semver): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

/**
 * Checks whether a required SDK range (e.g. "^1.0.0", "~1.0.0", ">=1.0.0", "1.0.0")
 * is satisfied by the host SDK version.
 */
export function isSdkCompatible(
  requiredRange: string,
  hostVersion: string = NOVA_PLUGIN_SDK_VERSION
): boolean {
  const host = parse(hostVersion);
  if (!host) return false;
  const match = /^(\^|~|>=|<=|>|<|=)?(.+)$/.exec(requiredRange.trim());
  if (!match) return false;
  const op = match[1] ?? "=";
  const target = parse(match[2] ?? "");
  if (!target) return false;

  const cmp = compare(host, target);
  switch (op) {
    case "=":
      return cmp === 0;
    case ">=":
      return cmp >= 0;
    case "<=":
      return cmp <= 0;
    case ">":
      return cmp > 0;
    case "<":
      return cmp < 0;
    case "^":
      return host.major === target.major && cmp >= 0;
    case "~":
      return host.major === target.major && host.minor === target.minor && cmp >= 0;
    default:
      return false;
  }
}

export function assertSdkCompatible(
  requiredRange: string,
  hostVersion: string = NOVA_PLUGIN_SDK_VERSION
): void {
  if (!isSdkCompatible(requiredRange, hostVersion)) {
    throw new NovaSdkError(
      "SDK_INCOMPATIBLE",
      `Plugin requires NOVA SDK ${requiredRange}, but host provides ${hostVersion}.`,
      { requiredRange, hostVersion }
    );
  }
}
