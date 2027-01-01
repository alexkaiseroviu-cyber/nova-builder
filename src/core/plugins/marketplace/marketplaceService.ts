import { checkSdkCompatibility, compareSemver } from "../compatibility";
import {
  NOVA_PLUGIN_SDK_VERSION,
  type InstalledPlugin,
  type PluginPermission,
} from "../contracts";
import type { PluginPackageManager } from "../packaging/packageManager";
import type {
  CatalogPluginListing,
  MarketplaceProvider,
  MarketplaceProviderHealth,
  MarketplaceSearchQuery,
  MarketplaceUpdateInfo,
} from "./marketplaceContracts";

export interface MarketplaceQueryResult {
  listings: (CatalogPluginListing & {
    compatible: boolean;
    compatibilityReason?: string;
  })[];
  providerHealth: MarketplaceProviderHealth[];
}

export class MarketplaceService {
  private readonly providers = new Map<string, MarketplaceProvider>();

  constructor(
    private readonly packageManager: PluginPackageManager,
    initialProviders: readonly MarketplaceProvider[] = []
  ) {
    for (const provider of initialProviders) {
      this.providers.set(provider.id, provider);
    }
  }

  public registerProvider(provider: MarketplaceProvider): void {
    this.providers.set(provider.id, provider);
  }

  public unregisterProvider(providerId: string): void {
    this.providers.delete(providerId);
  }

  public listProviders(): MarketplaceProvider[] {
    return Array.from(this.providers.values());
  }

  public async search(
    query: MarketplaceSearchQuery = {},
    hostSdkVersion: string = NOVA_PLUGIN_SDK_VERSION
  ): Promise<MarketplaceQueryResult> {
    const listings: MarketplaceQueryResult["listings"] = [];
    const providerHealth: MarketplaceProviderHealth[] = [];

    for (const provider of this.providers.values()) {
      try {
        const items = await provider.listPlugins(query);
        providerHealth.push({
          providerId: provider.id,
          providerName: provider.name,
          kind: provider.kind,
          ok: true,
          listingCount: items.length,
        });
        for (const item of items) {
          const latestMeta = item.versions.find(
            (v) => v.version === item.latestVersion
          );
          const compat = checkSdkCompatibility(
            latestMeta?.sdkVersion,
            hostSdkVersion
          );
          if (query.compatibleOnly && !compat.compatible) {
            continue;
          }
          listings.push({
            ...item,
            compatible: compat.compatible,
            ...(compat.reason ? { compatibilityReason: compat.reason } : {}),
          });
        }
      } catch (err: unknown) {
        providerHealth.push({
          providerId: provider.id,
          providerName: provider.name,
          kind: provider.kind,
          ok: false,
          listingCount: 0,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return { listings, providerHealth };
  }

  public async discoverUpdates(
    installed: readonly InstalledPlugin[],
    hostSdkVersion: string = NOVA_PLUGIN_SDK_VERSION
  ): Promise<MarketplaceUpdateInfo[]> {
    const { listings } = await this.search({}, hostSdkVersion);
    const byId = new Map(listings.map((l) => [l.id, l]));
    const updates: MarketplaceUpdateInfo[] = [];

    for (const plugin of installed) {
      const candidate = byId.get(plugin.id);
      if (!candidate) continue;
      if (compareSemver(candidate.latestVersion, plugin.manifest.version) > 0) {
        updates.push({
          pluginId: plugin.id,
          installedVersion: plugin.manifest.version,
          availableVersion: candidate.latestVersion,
          listing: candidate,
          compatible: candidate.compatible,
        });
      }
    }
    return updates;
  }

  public async installFromCatalog(
    listing: CatalogPluginListing,
    grantedPermissions: readonly PluginPermission[],
    version?: string
  ): Promise<InstalledPlugin> {
    const provider = this.providers.get(listing.providerId);
    if (!provider) {
      throw new Error(`Marketplace provider "${listing.providerId}" is not registered.`);
    }
    const pkg = await provider.fetchPackage(listing, version);
    const source = listing.sourceKind === "local" ? "local-catalog" : "remote-catalog";
    return this.packageManager.installPackage(pkg, grantedPermissions, source);
  }

  public async upgradeFromCatalog(
    listing: CatalogPluginListing,
    grantedPermissions: readonly PluginPermission[],
    version?: string
  ): Promise<InstalledPlugin> {
    const provider = this.providers.get(listing.providerId);
    if (!provider) {
      throw new Error(`Marketplace provider "${listing.providerId}" is not registered.`);
    }
    const pkg = await provider.fetchPackage(listing, version);
    const source = listing.sourceKind === "local" ? "local-catalog" : "remote-catalog";
    return this.packageManager.upgradePackage(pkg, grantedPermissions, source);
  }
}
