import { NOVA_PLUGIN_SDK_VERSION } from "./contracts";

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease?: string;
}

const SEMVER_CORE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseSemver(version: string): ParsedSemver | null {
  const match = SEMVER_CORE.exec(version.trim());
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  const prerelease = match[4];
  return prerelease ? { major, minor, patch, prerelease } : { major, minor, patch };
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return a.localeCompare(b);
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  if (pa.prerelease && !pb.prerelease) return -1;
  if (!pa.prerelease && pb.prerelease) return 1;
  if (pa.prerelease && pb.prerelease) {
    return pa.prerelease.localeCompare(pb.prerelease);
  }
  return 0;
}

export interface CompatibilityCheckResult {
  compatible: boolean;
  hostSdkVersion: string;
  requiredRange?: string;
  reason?: string;
}

/**
 * Evaluates whether a plugin's required sdkVersion range is compatible with the
 * active NOVA Plugin SDK version. Supports exact, ^, ~, >=, <=, >, <, =.
 */
export function checkSdkCompatibility(
  requiredRange: string | undefined,
  hostSdkVersion: string = NOVA_PLUGIN_SDK_VERSION
): CompatibilityCheckResult {
  if (!requiredRange) {
    return { compatible: true, hostSdkVersion };
  }
  const host = parseSemver(hostSdkVersion);
  if (!host) {
    return {
      compatible: false,
      hostSdkVersion,
      requiredRange,
      reason: `Invalid host SDK version "${hostSdkVersion}".`,
    };
  }

  const trimmed = requiredRange.trim();
  const opMatch = /^(\^|~|>=|<=|>|<|=)?(.+)$/.exec(trimmed);
  if (!opMatch) {
    return {
      compatible: false,
      hostSdkVersion,
      requiredRange,
      reason: `Invalid SDK version range "${requiredRange}".`,
    };
  }

  const op = opMatch[1] ?? "=";
  const targetStr = opMatch[2] ?? "";
  const target = parseSemver(targetStr);
  if (!target) {
    return {
      compatible: false,
      hostSdkVersion,
      requiredRange,
      reason: `Invalid semantic version "${targetStr}" in sdkVersion range.`,
    };
  }

  const cmp = compareSemver(hostSdkVersion, targetStr);
  let compatible = false;

  switch (op) {
    case "=":
      compatible = cmp === 0;
      break;
    case ">=":
      compatible = cmp >= 0;
      break;
    case "<=":
      compatible = cmp <= 0;
      break;
    case ">":
      compatible = cmp > 0;
      break;
    case "<":
      compatible = cmp < 0;
      break;
    case "^":
      if (target.major > 0) {
        compatible = host.major === target.major && cmp >= 0;
      } else if (target.minor > 0) {
        compatible = host.major === 0 && host.minor === target.minor && cmp >= 0;
      } else {
        compatible = host.major === 0 && host.minor === 0 && host.patch === target.patch;
      }
      break;
    case "~":
      compatible =
        host.major === target.major && host.minor === target.minor && cmp >= 0;
      break;
  }

  return compatible
    ? { compatible: true, hostSdkVersion, requiredRange }
    : {
        compatible: false,
        hostSdkVersion,
        requiredRange,
        reason: `Plugin requires SDK ${requiredRange}, but host provides ${hostSdkVersion}.`,
      };
}
