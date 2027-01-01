import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowUpCircle,
  CheckCircle2,
  Download,
  Globe,
  HardDrive,
  RefreshCw,
  Search,
  ShieldAlert,
} from "lucide-react";
import type { PluginCategory } from "../../core/plugins/contracts";
import type {
  CatalogPluginListing,
  MarketplaceProviderHealth,
  MarketplaceUpdateInfo,
} from "../../core/plugins/marketplace/marketplaceContracts";
import { RemoteCatalogProvider } from "../../core/plugins/marketplace/remoteCatalogProvider";
import { useApp } from "../../state/appServices";
import { ErrorBanner } from "../common/ErrorBanner";

type MarketplaceFilter =
  | "all"
  | "installed"
  | "local"
  | "available"
  | "updates"
  | "incompatible"
  | "disabled";

const CATEGORIES: readonly (PluginCategory | "all")[] = [
  "all",
  "productivity",
  "editor",
  "ai",
  "ui",
  "testing",
  "deployment",
  "developer-tools",
  "other",
];

export function PluginMarketplaceTab() {
  const {
    plugins,
    marketplaceService,
    refreshPlugins,
    pluginRuntime,
    activeProject,
  } = useApp();

  const [filter, setFilter] = useState<MarketplaceFilter>("all");
  const [category, setCategory] = useState<PluginCategory | "all">("all");
  const [searchText, setSearchText] = useState("");
  const [remoteUrl, setRemoteUrl] = useState("");
  const [listings, setListings] = useState<
    (CatalogPluginListing & { compatible: boolean; compatibilityReason?: string })[]
  >([]);
  const [providerHealth, setProviderHealth] = useState<MarketplaceProviderHealth[]>([]);
  const [updates, setUpdates] = useState<MarketplaceUpdateInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadCatalog = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [res, upd] = await Promise.all([
        marketplaceService.search({ text: searchText, category }),
        marketplaceService.discoverUpdates(plugins),
      ]);
      setListings(res.listings);
      setProviderHealth(res.providerHealth);
      setUpdates(upd);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to query catalog.");
    } finally {
      setLoading(false);
    }
  }, [marketplaceService, searchText, category, plugins]);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  const installedById = useMemo(
    () => new Map(plugins.map((p) => [p.id, p])),
    [plugins]
  );
  const updateIds = useMemo(
    () => new Set(updates.map((u) => u.pluginId)),
    [updates]
  );

  const handleConnectRemote = () => {
    setError(null);
    setNotice(null);
    const trimmed = remoteUrl.trim();
    if (!trimmed) return;
    try {
      const provider = new RemoteCatalogProvider({
        id: `remote-${Date.now()}`,
        name: new URL(trimmed).hostname,
        catalogUrl: trimmed,
      });
      marketplaceService.registerProvider(provider);
      setRemoteUrl("");
      setNotice(`Connected remote catalog provider "${provider.name}".`);
      void loadCatalog();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Invalid remote catalog URL.");
    }
  };

  const handleInstallListing = async (listing: CatalogPluginListing) => {
    setError(null);
    setNotice(null);
    try {
      const existing = installedById.get(listing.id);
      let installed;
      if (existing) {
        installed = await marketplaceService.upgradeFromCatalog(listing, listing.permissions);
        setNotice(`Upgraded ${listing.name} to v${listing.latestVersion}.`);
      } else {
        installed = await marketplaceService.installFromCatalog(listing, listing.permissions);
        setNotice(`Installed ${listing.name} v${listing.latestVersion}.`);
      }
      if (installed.enabled && installed.runtimeEntryCode) {
        try {
          await pluginRuntime.deactivatePlugin(installed.id);
          await pluginRuntime.activatePlugin(installed, activeProject?.id);
        } catch (activationError: unknown) {
          setError(
            `${installed.manifest.name} was installed, but its isolated runtime failed to start: ${
              activationError instanceof Error ? activationError.message : String(activationError)
            }`
          );
        }
      }
      await refreshPlugins();
      await loadCatalog();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Catalog installation failed.");
    }
  };

  const visibleListings = listings.filter((item) => {
    const installed = installedById.get(item.id);
    switch (filter) {
      case "installed":
        return Boolean(installed);
      case "local":
        return item.sourceKind === "local";
      case "available":
        return !installed && item.compatible;
      case "updates":
        return updateIds.has(item.id);
      case "incompatible":
        return !item.compatible;
      case "disabled":
        return Boolean(installed && !installed.enabled);
      default:
        return true;
    }
  });

  const disabledPlugins = plugins.filter((p) => !p.enabled);

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-amber-500/30 bg-amber-950/20 p-3.5 text-xs text-amber-200">
        <div className="flex items-start gap-2">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <div>
            <p className="font-semibold text-amber-100">
              Provider-Independent Marketplace Foundation
            </p>
            <p className="mt-0.5 text-amber-200/80">
              No public remote marketplace is connected by default. Only your Local
              Development Catalog and explicitly configured HTTPS catalog providers
              are queried. Unsigned plugins are never marked as verified.
            </p>
          </div>
        </div>
      </div>

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
      {notice && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-200">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
          {notice}
        </div>
      )}

      <div className="grid gap-3 md:grid-cols-2">
        <div className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2">
          <Search className="h-4 w-4 text-slate-400" />
          <input
            type="text"
            aria-label="Search marketplace plugins"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="Search catalog by name, ID, or publisher..."
            className="w-full bg-transparent text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none"
          />
          <select
            aria-label="Filter by category"
            value={category}
            onChange={(e) => setCategory(e.target.value as PluginCategory | "all")}
            className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200"
          >
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2">
          <Globe className="h-4 w-4 text-slate-400" />
          <input
            type="url"
            aria-label="Remote HTTPS catalog URL"
            value={remoteUrl}
            onChange={(e) => setRemoteUrl(e.target.value)}
            placeholder="https://catalog.example.com/nova-plugins.json"
            className="w-full bg-transparent text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={handleConnectRemote}
            className="shrink-0 rounded-md border border-indigo-500/40 bg-indigo-600/20 px-2.5 py-1 text-xs font-medium text-indigo-200 hover:bg-indigo-600/30"
          >
            Add Provider
          </button>
          <button
            type="button"
            aria-label="Refresh catalog"
            onClick={() => void loadCatalog()}
            className="rounded-md border border-slate-700 bg-slate-800 p-1.5 text-slate-300 hover:text-white"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {/* Distinct status filter pills */}
      <div className="flex flex-wrap items-center gap-1.5">
        {(
          [
            ["all", `All (${listings.length})`],
            ["installed", `Installed (${plugins.length})`],
            ["local", `Local (${listings.filter((l) => l.sourceKind === "local").length})`],
            ["available", `Available (${listings.filter((l) => !installedById.has(l.id) && l.compatible).length})`],
            ["updates", `Updates (${updates.length})`],
            ["incompatible", `Incompatible (${listings.filter((l) => !l.compatible).length})`],
            ["disabled", `Disabled (${disabledPlugins.length})`],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setFilter(key)}
            className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
              filter === key
                ? "border-indigo-400 bg-indigo-600/25 text-white"
                : "border-slate-800 bg-slate-900/70 text-slate-400 hover:text-slate-200"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Provider health summary */}
      <div className="flex flex-wrap gap-2 text-[11px]">
        {providerHealth.map((ph) => (
          <span
            key={ph.providerId}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 ${
              ph.ok
                ? "border-slate-800 bg-slate-900 text-slate-300"
                : "border-rose-500/40 bg-rose-950/30 text-rose-200"
            }`}
          >
            {ph.kind === "local" ? (
              <HardDrive className="h-3 w-3 text-indigo-400" />
            ) : (
              <Globe className="h-3 w-3 text-sky-400" />
            )}
            {ph.providerName}: {ph.ok ? `${ph.listingCount} listings` : ph.error}
          </span>
        ))}
      </div>

      {/* Listing cards */}
      {filter === "disabled" && disabledPlugins.length > 0 && visibleListings.length === 0 ? (
        <div className="grid gap-3 md:grid-cols-2">
          {disabledPlugins.map((p) => (
            <div
              key={p.id}
              className="rounded-xl border border-slate-800 bg-slate-900/60 p-4"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white">{p.manifest.name}</h3>
                <span className="rounded-full border border-slate-700 bg-slate-800 px-2 py-0.5 text-[10px] text-slate-300">
                  Disabled
                </span>
              </div>
              <p className="mt-1 text-xs text-slate-400">{p.manifest.description}</p>
            </div>
          ))}
        </div>
      ) : visibleListings.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-800 bg-slate-900/30 p-8 text-center text-xs text-slate-400">
          No matching plugins in active catalogs. Package a plugin in Developer
          Studio to publish it to your Local Development Catalog, or connect an
          HTTPS catalog provider above.
        </div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {visibleListings.map((item) => {
            const installed = installedById.get(item.id);
            const hasUpdate = updateIds.has(item.id);
            return (
              <div
                key={`${item.providerId}:${item.id}`}
                className="flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-900/70 p-4"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-white">
                        {item.name}
                      </h3>
                      <p className="font-mono text-[11px] text-slate-400">
                        {item.id} · v{item.latestVersion} · {item.publisher.name}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      <span className="rounded-full border border-slate-700 bg-slate-800 px-2 py-0.5 text-[10px] text-slate-300">
                        {item.sourceKind === "local" ? "Local" : "Catalog"}
                      </span>
                      {!item.compatible && (
                        <span className="rounded-full border border-rose-500/40 bg-rose-950/40 px-2 py-0.5 text-[10px] text-rose-200">
                          Incompatible
                        </span>
                      )}
                      {item.trustStatus !== "verified" && (
                        <span className="inline-flex items-center gap-0.5 rounded-full border border-amber-500/30 bg-amber-950/30 px-2 py-0.5 text-[10px] text-amber-200">
                          <ShieldAlert className="h-2.5 w-2.5" />
                          {item.trustStatus}
                        </span>
                      )}
                    </div>
                  </div>
                  <p className="mt-2 text-xs text-slate-300">{item.description}</p>
                  {item.compatibilityReason && (
                    <p className="mt-1.5 text-[11px] text-rose-300">
                      {item.compatibilityReason}
                    </p>
                  )}
                </div>
                <div className="mt-3 flex items-center justify-between border-t border-slate-800 pt-2.5">
                  <span className="text-[11px] text-slate-400">
                    {item.permissions.length} permission(s) · {item.moderationStatus}
                  </span>
                  <button
                    type="button"
                    disabled={!item.compatible || (Boolean(installed) && !hasUpdate)}
                    onClick={() => void handleInstallListing(item)}
                    className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-2.5 py-1 text-xs font-medium text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {hasUpdate ? (
                      <>
                        <ArrowUpCircle className="h-3.5 w-3.5" />
                        Update to v{item.latestVersion}
                      </>
                    ) : installed ? (
                      "Installed"
                    ) : (
                      <>
                        <Download className="h-3.5 w-3.5" />
                        Install
                      </>
                    )}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
