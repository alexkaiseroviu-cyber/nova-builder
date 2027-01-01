import { describe, expect, it } from "vitest";
import { MemoryStorageAdapter } from "../core/storage/memoryAdapter";
import { IndexedDBStorageAdapter } from "../core/storage/indexedDbAdapter";
import { PluginService } from "../core/plugins/pluginService";
import { NOVA_PLUGIN_MANIFEST_V2 } from "../core/plugins/contracts";
import {
  createPluginPackage,
  inspectPluginPackage,
  PluginPackageError,
  PluginPackageManager,
  validatePluginPackage,
} from "../core/plugins/packaging/packageManager";
import { LocalCatalogProvider } from "../core/plugins/marketplace/localCatalogProvider";
import { RemoteCatalogProvider } from "../core/plugins/marketplace/remoteCatalogProvider";
import { MarketplaceService } from "../core/plugins/marketplace/marketplaceService";

function sampleManifest(version = "1.0.0", id = "org.nova.pkgtest") {
  return {
    manifestVersion: NOVA_PLUGIN_MANIFEST_V2,
    id,
    name: "Package Test Plugin",
    version,
    description: "Verifies packaging, integrity, upgrade, rollback, and marketplace.",
    author: "NOVA",
    sdkVersion: "^1.0.0",
    entry: "index.js",
    category: "developer-tools" as const,
    permissions: ["editor.commands.register" as const],
    commands: [
      {
        id: "hello",
        name: "Hello",
        description: "Returns greeting.",
        action: { type: "runtime-handler" as const, handler: "hello" },
      },
    ],
  };
}

describe("Plugin Packaging (.nova-plugin) — create, validate, integrity, upgrade & rollback", () => {
  it("creates, inspects, installs, upgrades, rolls back, and removes a .nova-plugin package", async () => {
    const storage = new MemoryStorageAdapter();
    const service = new PluginService(storage);
    const manager = new PluginPackageManager(service);

    const pkgV1 = await createPluginPackage({
      manifest: sampleManifest("1.0.0"),
      entryCode: 'exports.activate = (n) => n.registerCommand("hello", () => "v1");',
      assets: { "README.md": "# v1" },
    });

    const inspection = await inspectPluginPackage(pkgV1);
    expect(inspection.valid).toBe(true);
    expect(inspection.integrityVerified).toBe(true);
    expect(inspection.trustStatus).toBe("unsigned");
    expect(inspection.assetPaths).toEqual(["README.md"]);

    const installed = await manager.installPackage(pkgV1, ["editor.commands.register"]);
    expect(installed.manifest.version).toBe("1.0.0");
    expect(installed.trustStatus).toBe("unsigned");

    const pkgV2 = await createPluginPackage({
      manifest: sampleManifest("1.1.0"),
      entryCode: 'exports.activate = (n) => n.registerCommand("hello", () => "v2");',
    });
    const upgraded = await manager.upgradePackage(pkgV2, ["editor.commands.register"]);
    expect(upgraded.manifest.version).toBe("1.1.0");
    expect((await service.listBackups("org.nova.pkgtest"))).toHaveLength(1);

    const rolledBack = await manager.rollbackPackage("org.nova.pkgtest");
    expect(rolledBack.manifest.version).toBe("1.0.0");

    await manager.removePackage("org.nova.pkgtest");
    expect(await service.getInstalled("org.nova.pkgtest")).toBeNull();
  });

  it("rejects tampered packages, path traversal assets, unsupported executables, and malformed envelopes", async () => {
    const pkg = await createPluginPackage({
      manifest: sampleManifest("1.0.0"),
      entryCode: "exports.activate = () => {};",
    });

    // Tamper entryCode after SHA-256 hash was computed
    const tampered = { ...pkg, entryCode: "exports.activate = () => 'evil';" };
    await expect(validatePluginPackage(tampered)).rejects.toThrow(PluginPackageError);

    // Reject path traversal in assets
    await expect(
      createPluginPackage({
        manifest: sampleManifest("1.0.0"),
        assets: { "../escape.txt": "bad" },
      })
    ).rejects.toThrow(PluginPackageError);

    // Reject unsupported executable formats
    for (const badAsset of ["bin/run.sh", "native/mod.dll", "payload.exe", "code.wasm"]) {
      await expect(
        createPluginPackage({
          manifest: sampleManifest("1.0.0"),
          assets: { [badAsset]: "binary" },
        })
      ).rejects.toThrow(PluginPackageError);
    }

    // Reject malformed envelope
    await expect(validatePluginPackage({ formatVersion: 99 })).rejects.toThrow(
      PluginPackageError
    );
  });

  it("persists plugin KV storage and version backups across IndexedDB restarts", async () => {
    const dbName = `nova-phase13-idb-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const first = new IndexedDBStorageAdapter(dbName);
    const service = new PluginService(first);
    const manager = new PluginPackageManager(service);

    const v1 = await createPluginPackage({ manifest: sampleManifest("1.0.0") });
    const v2 = await createPluginPackage({ manifest: sampleManifest("2.0.0") });
    await manager.installPackage(v1, ["editor.commands.register"]);
    await first.setPluginStorageValue("org.nova.pkgtest", "theme", "midnight");
    await manager.upgradePackage(v2, ["editor.commands.register"]);
    await first.close();

    const second = new IndexedDBStorageAdapter(dbName);
    expect(await second.getPluginStorageValue("org.nova.pkgtest", "theme")).toBe("midnight");
    const backups = await second.listPluginBackups("org.nova.pkgtest");
    expect(backups).toHaveLength(1);
    expect(backups[0]?.version).toBe("1.0.0");
    await second.close();
  });
});

describe("Marketplace Infrastructure — local catalog, remote provider & failure isolation", () => {
  it("supports local dev catalog search, update discovery, and installation", async () => {
    const storage = new MemoryStorageAdapter();
    const service = new PluginService(storage);
    const manager = new PluginPackageManager(service);
    const local = new LocalCatalogProvider();
    const marketplace = new MarketplaceService(manager, [local]);

    // Starts empty — no fake invented plugins
    expect((await marketplace.search()).listings).toHaveLength(0);

    const v1 = await createPluginPackage({ manifest: sampleManifest("1.0.0") });
    const listing = await local.registerLocalPackage(v1);
    const installed = await marketplace.installFromCatalog(listing, [
      "editor.commands.register",
    ]);
    expect(installed.source).toBe("local-catalog");

    const v2 = await createPluginPackage({ manifest: sampleManifest("1.2.0") });
    await local.registerLocalPackage(v2);

    const updates = await marketplace.discoverUpdates([installed]);
    expect(updates).toHaveLength(1);
    expect(updates[0]?.availableVersion).toBe("1.2.0");
  });

  it("handles remote marketplace provider failures gracefully without breaking other providers", async () => {
    const storage = new MemoryStorageAdapter();
    const service = new PluginService(storage);
    const manager = new PluginPackageManager(service);
    const local = new LocalCatalogProvider();
    await local.registerLocalPackage(
      await createPluginPackage({ manifest: sampleManifest("1.0.0") })
    );

    const failingRemote = new RemoteCatalogProvider({
      id: "broken-remote",
      name: "Broken Catalog",
      catalogUrl: "https://catalog.example.com/index.json",
      fetcher: async () => new Response("Internal Error", { status: 500 }),
    });

    const marketplace = new MarketplaceService(manager, [local, failingRemote]);
    const result = await marketplace.search();

    expect(result.listings).toHaveLength(1);
    expect(result.providerHealth).toHaveLength(2);
    expect(result.providerHealth.find((p) => p.providerId === "local-dev-catalog")?.ok).toBe(true);
    expect(result.providerHealth.find((p) => p.providerId === "broken-remote")?.ok).toBe(false);

    // Reject non-HTTPS and private remote catalog URLs
    expect(
      () =>
        new RemoteCatalogProvider({
          id: "insecure",
          name: "HTTP",
          catalogUrl: "http://catalog.example.com/index.json",
        })
    ).toThrow(/HTTPS/i);
    expect(
      () =>
        new RemoteCatalogProvider({
          id: "ssrf",
          name: "Localhost",
          catalogUrl: "https://127.0.0.1/index.json",
        })
    ).toThrow(/localhost|private/i);
  });
});
