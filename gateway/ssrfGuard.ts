import { lookup as defaultDnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { NovaProviderError } from "../src/core/ai/contracts.js";

export type DnsLookupFn = (
  hostname: string
) => Promise<Array<{ address: string; family: number }>>;

export interface SsrfGuardOptions {
  allowHttp?: boolean;
  gatewayHost?: string;
  gatewayPort?: number;
  dnsLookup?: DnsLookupFn;
}

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata.google.internal",
  "metadata.goog",
]);

function parseIPv4(ip: string): [number, number, number, number] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

export function isBlockedIPv4(ip: string): boolean {
  const octets = parseIPv4(ip);
  if (!octets) return true;
  const [a, b] = octets;

  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a >= 224) return true; // multicast & reserved
  return false;
}

export function isBlockedIPv6(rawIp: string): boolean {
  const ip = rawIp.toLowerCase().replace(/^\[|\]$/g, "");
  if (ip === "::1" || ip === "::" || ip === "0:0:0:0:0:0:0:1" || ip === "0:0:0:0:0:0:0:0") {
    return true;
  }
  // IPv4-mapped IPv6 ::ffff:a.b.c.d
  const v4Mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (v4Mapped?.[1]) {
    return isBlockedIPv4(v4Mapped[1]);
  }
  // WHATWG URL normalizes ::ffff:127.0.0.1 -> ::ffff:7f00:1
  const v4HexMapped = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (v4HexMapped?.[1] && v4HexMapped[2]) {
    const hi = parseInt(v4HexMapped[1], 16);
    const lo = parseInt(v4HexMapped[2], 16);
    const dotted = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    return isBlockedIPv4(dotted);
  }
  // Unique local fc00::/7 (fc.. or fd..)
  if (ip.startsWith("fc") || ip.startsWith("fd")) return true;
  // Link-local fe80::/10 (fe8.. feb..)
  if (/^fe[89ab]/i.test(ip)) return true;
  // Multicast ff00::/8
  if (ip.startsWith("ff")) return true;
  return false;
}

export function isBlockedIpAddress(address: string): boolean {
  const clean = address.replace(/^\[|\]$/g, "");
  const version = isIP(clean);
  if (version === 4) return isBlockedIPv4(clean);
  if (version === 6) return isBlockedIPv6(clean);
  return true;
}

export async function assertSafeExternalUrl(
  rawUrl: string,
  providerId: string,
  options: SsrfGuardOptions = {}
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new NovaProviderError({
      category: "configuration_error",
      providerId,
      retryable: false,
      message: `Invalid URL "${rawUrl}". Provide a valid HTTPS URL.`,
    });
  }

  const allowHttp = options.allowHttp ?? false;
  if (parsed.protocol !== "https:" && !(allowHttp && parsed.protocol === "http:")) {
    throw new NovaProviderError({
      category: "configuration_error",
      providerId,
      retryable: false,
      message: `Disallowed URL scheme "${parsed.protocol}". Generic HTTP endpoints require https://.`,
    });
  }

  if (parsed.username || parsed.password) {
    throw new NovaProviderError({
      category: "configuration_error",
      providerId,
      retryable: false,
      message: "Credentials must not be embedded inside endpoint URLs.",
    });
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  ) {
    throw new NovaProviderError({
      category: "configuration_error",
      providerId,
      retryable: false,
      message: `Blocked internal or loopback hostname "${hostname}".`,
    });
  }

  // Prevent local gateway self-recursion
  const targetPort =
    parsed.port !== ""
      ? Number(parsed.port)
      : parsed.protocol === "https:"
        ? 443
        : 80;
  if (
    options.gatewayPort !== undefined &&
    targetPort === options.gatewayPort &&
    (hostname === (options.gatewayHost ?? "127.0.0.1") ||
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "::1")
  ) {
    throw new NovaProviderError({
      category: "configuration_error",
      providerId,
      retryable: false,
      message: "Blocked recursive request targeting the local NOVA gateway.",
    });
  }

  // Direct IP literal check
  const ipVersion = isIP(hostname);
  if (ipVersion !== 0) {
    if (isBlockedIpAddress(hostname)) {
      throw new NovaProviderError({
        category: "configuration_error",
        providerId,
        retryable: false,
        message: `Blocked private, loopback, or link-local IP address "${hostname}".`,
      });
    }
    return parsed;
  }

  // DNS resolution check against private/loopback rebinding
  const dnsLookup =
    options.dnsLookup ??
    ((host: string) => defaultDnsLookup(host, { all: true }));

  let records: Array<{ address: string; family: number }>;
  try {
    records = await dnsLookup(hostname);
  } catch (err) {
    throw new NovaProviderError({
      category: "provider_unavailable",
      providerId,
      retryable: true,
      message: `Could not resolve hostname "${hostname}".`,
      details: err instanceof Error ? err.message : undefined,
    });
  }

  if (records.length === 0) {
    throw new NovaProviderError({
      category: "provider_unavailable",
      providerId,
      retryable: true,
      message: `Hostname "${hostname}" did not resolve to any IP address.`,
    });
  }

  for (const record of records) {
    if (isBlockedIpAddress(record.address)) {
      throw new NovaProviderError({
        category: "configuration_error",
        providerId,
        retryable: false,
        message: `Hostname "${hostname}" resolved to blocked private/loopback address "${record.address}".`,
      });
    }
  }

  return parsed;
}
