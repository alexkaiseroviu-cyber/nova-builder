import { validatePluginPackage } from "../packaging/packageManager";
import type { NovaPluginPackage } from "../packaging/packageContract";
import type {
  CatalogPluginListing,
  MarketplaceProvider,
  MarketplaceSearchQuery,
} from "./marketplaceContracts";

/**
 * Local development catalog provider.
 * Starts empty — never fabricates or invents fake marketplace plugins.
 * Developers can register real local .nova-plugin packages during development.
 */
export class LocalCatalogProvider implements MarketplaceProvider {
  public readonly id = "local-dev-catalog";
  public readonly name = "Local Development Catalog";
  public readonly kind = "local" as const;

  private readonly listings = new Map<string, CatalogPluginListing>();

  public async registerLocalPackage(
    rawPackage: unknown
  ): Promise<CatalogPluginListing> {
    const { pkg, trustStatus } = await validatePluginPackage(rawPackage);
    const listing: CatalogPluginListing = {
      id: pkg.manifest.id,
      name: pkg.manifest.name,
      summary: pkg.manifest.description.slice(0, 140),
      description: pkg.manifest.description,
      category: pkg.manifest.category ?? "developer-tools",
      publisher: pkg.manifest.publisher ?? {
        name: pkg.manifest.author,
        verified: false,
      },
      latestVersion: pkg.manifest.version,
      versions: [
        {
          version: pkg.manifest.version,
          sdkVersion: pkg.sdkVersion,
          publishedAt: pkg.createdAt,
          sha256: pkg.integrity.packageSha256,
          sizeBytes: JSON.stringify(pkg).length,
        },
      ],
      permissions: [...pkg.manifest.permissions],
      ...(pkg.manifest.homepage ? { homepage: pkg.manifest.homepage } : {}),
      trustStatus,
      moderationStatus: "unreviewed",
      providerId: this.id,
      sourceKind: "local",
      inlinePackage: pkg,
    };
    this.listings.set(listing.id, listing);
    return structuredClone(listing);
  }

  public removeLocalPackage(pluginId: string): void {
    this.listings.delete(pluginId);
  }

  public async listPlugins(
    query: MarketplaceSearchQuery = {}
  ): Promise<CatalogPluginListing[]> {
    const q = query.text?.trim().toLowerCase() ?? "";
    return Array.from(this.listings.values())
      .filter((item) => {
        if (query.category && query.category !== "all" && item.category !== query.category) {
          return false;
        }
        if (q) {
          const hay = `${item.id} ${item.name} ${item.description} ${item.publisher.name}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .map((item) => structuredClone(item));
  }

  public async fetchPackage(listing: CatalogPluginListing): Promise<NovaPluginPackage> {
    const stored = this.listings.get(listing.id);
    if (!stored?.inlinePackage) {
      throw new Error(`Local package for "${listing.id}" is not available.`);
    }
    return structuredClone(stored.inlinePackage);
  }
}
