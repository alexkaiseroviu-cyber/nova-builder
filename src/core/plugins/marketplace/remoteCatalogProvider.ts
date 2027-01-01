import { isPrivateOrLoopbackHost } from "../capabilities";
import type { NovaPluginPackage } from "../packaging/packageContract";
import { validatePluginPackage } from "../packaging/packageManager";
import type {
  CatalogPluginListing,
  MarketplaceProvider,
  MarketplaceSearchQuery,
} from "./marketplaceContracts";

export interface RemoteCatalogProviderOptions {
  id: string;
  name: string;
  catalogUrl: string;
  fetcher?: typeof fetch;
}

function assertSafeHttpsUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "https:") {
    throw new Error("Remote marketplace catalog must use HTTPS.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Remote marketplace URL must not contain embedded credentials.");
  }
  if (isPrivateOrLoopbackHost(parsed.hostname)) {
    throw new Error("Remote marketplace URL cannot target localhost or private networks.");
  }
  return parsed.toString();
}

/**
 * Provider-independent remote HTTPS marketplace adapter.
 * Validates catalog responses and verifies cryptographic SHA-256 package integrity
 * before returning any downloadable package.
 */
export class RemoteCatalogProvider implements MarketplaceProvider {
  public readonly id: string;
  public readonly name: string;
  public readonly kind = "remote" as const;
  private readonly catalogUrl: string;
  private readonly fetcher: typeof fetch;

  constructor(options: RemoteCatalogProviderOptions) {
    this.id = options.id;
    this.name = options.name;
    this.catalogUrl = assertSafeHttpsUrl(options.catalogUrl);
    this.fetcher = options.fetcher ?? fetch;
  }

  public async listPlugins(
    query: MarketplaceSearchQuery = {}
  ): Promise<CatalogPluginListing[]> {
    const response = await this.fetcher(this.catalogUrl, {
      method: "GET",
      credentials: "omit",
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      throw new Error(
        `Marketplace catalog request failed with HTTP ${response.status}.`
      );
    }
    const payload = (await response.json()) as unknown;
    if (
      !payload ||
      typeof payload !== "object" ||
      !Array.isArray((payload as Record<string, unknown>).plugins)
    ) {
      throw new Error("Remote marketplace catalog returned an invalid schema.");
    }

    const q = query.text?.trim().toLowerCase() ?? "";
    const rawList = (payload as { plugins: unknown[] }).plugins;
    const listings: CatalogPluginListing[] = [];

    for (const raw of rawList) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const item = raw as Record<string, unknown>;
      if (
        typeof item.id !== "string" ||
        typeof item.name !== "string" ||
        typeof item.latestVersion !== "string"
      ) {
        continue;
      }
      const listing: CatalogPluginListing = {
        id: item.id,
        name: item.name,
        summary: String(item.summary ?? item.description ?? "").slice(0, 140),
        description: String(item.description ?? ""),
        category: (item.category as CatalogPluginListing["category"]) ?? "other",
        publisher:
          item.publisher && typeof item.publisher === "object"
            ? {
                name: String((item.publisher as Record<string, unknown>).name ?? "Unknown"),
                verified: false, // Remote JSON cannot self-assert cryptographic verification
              }
            : { name: "Unknown", verified: false },
        latestVersion: item.latestVersion,
        versions: Array.isArray(item.versions)
          ? (item.versions as CatalogPluginListing["versions"])
          : [],
        permissions: Array.isArray(item.permissions)
          ? (item.permissions as CatalogPluginListing["permissions"])
          : [],
        trustStatus: "unsigned",
        moderationStatus:
          item.moderationStatus === "approved" ||
          item.moderationStatus === "flagged" ||
          item.moderationStatus === "suspended"
            ? item.moderationStatus
            : "unreviewed",
        providerId: this.id,
        sourceKind: "remote",
      };
      if (query.category && query.category !== "all" && listing.category !== query.category) {
        continue;
      }
      if (q) {
        const hay = `${listing.id} ${listing.name} ${listing.description}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      listings.push(listing);
    }

    return listings;
  }

  public async fetchPackage(
    listing: CatalogPluginListing,
    version?: string
  ): Promise<NovaPluginPackage> {
    if (listing.moderationStatus === "suspended") {
      throw new Error(`Plugin "${listing.id}" is suspended and cannot be installed.`);
    }
    const targetVersion = version ?? listing.latestVersion;
    const entry = listing.versions.find((v) => v.version === targetVersion);
    if (!entry?.downloadUrl) {
      throw new Error(
        `No download URL available for "${listing.id}@${targetVersion}".`
      );
    }
    const safeUrl = assertSafeHttpsUrl(entry.downloadUrl);
    const res = await this.fetcher(safeUrl, {
      method: "GET",
      credentials: "omit",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) {
      throw new Error(`Package download failed with HTTP ${res.status}.`);
    }
    const rawPkg = (await res.json()) as unknown;
    const { pkg } = await validatePluginPackage(rawPkg);
    if (entry.sha256 && pkg.integrity.packageSha256 !== entry.sha256) {
      throw new Error(
        `Downloaded package SHA-256 does not match catalog metadata for "${listing.id}@${targetVersion}".`
      );
    }
    return pkg;
  }
}
