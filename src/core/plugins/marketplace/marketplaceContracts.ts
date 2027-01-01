import type {
  PluginCategory,
  PluginPermission,
  PluginPublisherInfo,
  PluginTrustStatus,
} from "../contracts";
import type { NovaPluginPackage } from "../packaging/packageContract";

export type ModerationStatus =
  | "unreviewed"
  | "approved"
  | "flagged"
  | "suspended";

export interface CatalogVersionEntry {
  version: string;
  sdkVersion: string;
  publishedAt: string;
  sha256: string;
  sizeBytes?: number;
  downloadUrl?: string;
  changelog?: string;
}

export interface CatalogPluginListing {
  id: string;
  name: string;
  summary: string;
  description: string;
  category: PluginCategory;
  publisher: PluginPublisherInfo;
  latestVersion: string;
  versions: CatalogVersionEntry[];
  permissions: PluginPermission[];
  homepage?: string;
  trustStatus: PluginTrustStatus;
  moderationStatus: ModerationStatus;
  providerId: string;
  sourceKind: "local" | "remote";
  /** Optional embedded package for local development catalog entries */
  inlinePackage?: NovaPluginPackage;
}

export interface MarketplaceSearchQuery {
  text?: string;
  category?: PluginCategory | "all";
  compatibleOnly?: boolean;
}

export interface MarketplaceProvider {
  readonly id: string;
  readonly name: string;
  readonly kind: "local" | "remote";
  listPlugins(query?: MarketplaceSearchQuery): Promise<CatalogPluginListing[]>;
  fetchPackage(listing: CatalogPluginListing, version?: string): Promise<NovaPluginPackage>;
}

export interface MarketplaceProviderHealth {
  providerId: string;
  providerName: string;
  kind: "local" | "remote";
  ok: boolean;
  listingCount: number;
  error?: string;
}

export interface MarketplaceUpdateInfo {
  pluginId: string;
  installedVersion: string;
  availableVersion: string;
  listing: CatalogPluginListing;
  compatible: boolean;
}
