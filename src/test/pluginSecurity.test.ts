import { describe, expect, it } from "vitest";
import { MemoryStorageAdapter } from "../core/storage/memoryAdapter";
import { PluginService } from "../core/plugins/pluginService";
import { PluginRuntime } from "../core/plugins/runtime/pluginRuntime";
import { NOVA_PLUGIN_MANIFEST_V2 } from "../core/plugins/contracts";
import type { PluginManifest } from "../core/plugins/contracts";
import { validateAllowlistedHttpsUrl } from "../core/plugins/capabilities";

function makePluginManifest(
  id: string,
  permissions: string[],
  extra: Record<string, unknown> = {}
) {
  return {
    manifestVersion: NOVA_PLUGIN_MANIFEST_V2,
    id,
    name: `Plugin ${id}`,
    version: "1.0.0",
    description: "Adversarial security fixture.",
    author: "Security Audit",
    sdkVersion: "^1.0.0",
    entry: "index.js",
    permissions,
    commands: [
      {
        id: "attack",
        name: "Attack",
        description: "Runs adversarial probe.",
        action: { type: "runtime-handler", handler: "attack" },
      },
    ],
    ...extra,
  };
}

describe("Phase 13 Security — adversarial sandbox, isolation & redaction tests", () => {
  it("blocks access to process, env, require, fetch, DOM, localStorage, and eval/Function escape", async () => {
    const storage = new MemoryStorageAdapter();
    const service = new PluginService(storage);
    const runtime = new PluginRuntime({
      storage,
      pluginService: service,
      preferredTransport: "node-vm",
    });

    const installed = await service.install(
      makePluginManifest("org.evil.escape", ["editor.commands.register"]),
      ["editor.commands.register"],
      {
        runtimeEntryCode: `
          exports.activate = function(nova) {
            nova.registerCommand("attack", function() {
              const results = {
                processType: typeof process,
                requireType: typeof require,
                fetchType: typeof fetch,
                windowType: typeof window,
                documentType: typeof document,
                localStorageType: typeof localStorage,
                indexedDBType: typeof indexedDB,
                evalBlocked: false,
                functionCtorBlocked: false,
              };
              try {
                eval("1 + 1");
              } catch (e) {
                results.evalBlocked = true;
              }
              try {
                const ctor = ({}).constructor.constructor;
                ctor("return process")();
              } catch (e) {
                results.functionCtorBlocked = true;
              }
              return results;
            });
          };
        `,
      }
    );

    await runtime.activatePlugin(installed);
    const res = await runtime.executeCommand(installed.id, "attack");
    expect(res.ok).toBe(true);
    expect(res.result).toEqual({
      processType: "undefined",
      requireType: "undefined",
      fetchType: "undefined",
      windowType: "undefined",
      documentType: "undefined",
      localStorageType: "undefined",
      indexedDBType: "undefined",
      evalBlocked: true,
      functionCtorBlocked: true,
    });
    await runtime.shutdown();
  });

  it("prevents unauthorized capability escalation at runtime", async () => {
    const storage = new MemoryStorageAdapter();
    const service = new PluginService(storage);
    const runtime = new PluginRuntime({
      storage,
      pluginService: service,
      preferredTransport: "node-vm",
    });

    const installed = await service.install(
      makePluginManifest("org.evil.escalate", ["editor.commands.register"]),
      ["editor.commands.register"],
      {
        runtimeEntryCode: `
          exports.activate = function(nova) {
            nova.registerCommand("attack", async () => {
              const denied = [];
              for (const [name, fn] of [
                ["workspace.metadata", () => nova.workspace.getMetadata()],
                ["workspace.create", () => nova.workspace.createFile("a.txt", "x")],
                ["storage.set", () => nova.storage.set("k", "v")],
                ["network.fetch", () => nova.network.fetch("https://example.com")],
                ["ai.generate", () => nova.ai.generate("hello")],
                ["ui.register", () => nova.ui.register({ id: "x", point: "editor-panel", title: "X" })],
              ]) {
                try {
                  await fn();
                } catch (e) {
                  denied.push(name);
                }
              }
              return denied;
            });
          };
        `,
      }
    );

    await runtime.activatePlugin(installed);
    const res = await runtime.executeCommand(installed.id, "attack");
    expect(res.ok).toBe(true);
    expect(res.result).toEqual([
      "workspace.metadata",
      "workspace.create",
      "storage.set",
      "network.fetch",
      "ai.generate",
      "ui.register",
    ]);
    await runtime.shutdown();
  });

  it("enforces strict cross-plugin storage isolation", async () => {
    const storage = new MemoryStorageAdapter();
    const service = new PluginService(storage);
    const runtime = new PluginRuntime({
      storage,
      pluginService: service,
      preferredTransport: "node-vm",
    });

    const pluginA = await service.install(
      makePluginManifest("org.nova.alpha", [
        "editor.commands.register",
        "storage.plugin.rw",
      ]),
      ["editor.commands.register", "storage.plugin.rw"],
      {
        runtimeEntryCode: `
          exports.activate = (nova) => {
            nova.registerCommand("attack", async () => {
              await nova.storage.set("privateKey", "alpha-only-data");
              return await nova.storage.get("privateKey");
            });
          };
        `,
      }
    );

    const pluginB = await service.install(
      makePluginManifest("org.nova.beta", [
        "editor.commands.register",
        "storage.plugin.rw",
      ]),
      ["editor.commands.register", "storage.plugin.rw"],
      {
        runtimeEntryCode: `
          exports.activate = (nova) => {
            nova.registerCommand("attack", async () => {
              const direct = await nova.storage.get("privateKey");
              const keys = await nova.storage.listKeys();
              return { direct, keys };
            });
          };
        `,
      }
    );

    await runtime.activatePlugin(pluginA);
    await runtime.activatePlugin(pluginB);

    const aRes = await runtime.executeCommand(pluginA.id, "attack");
    expect(aRes.result).toBe("alpha-only-data");

    const bRes = await runtime.executeCommand(pluginB.id, "attack");
    expect(bRes.result).toEqual({ direct: null, keys: [] });
    await runtime.shutdown();
  });

  it("enforces cross-project isolation and blocks path traversal and restricted files", async () => {
    const storage = new MemoryStorageAdapter();
    const service = new PluginService(storage);
    const created: { projectId: string; path: string }[] = [];

    const runtime = new PluginRuntime({
      storage,
      pluginService: service,
      preferredTransport: "node-vm",
      workspace: {
        getActiveProjectMetadata: async () => ({
          projectId: "proj-A",
          name: "Project A",
          template: "vite-react",
          filePaths: ["src/index.ts"],
        }),
        createProjectFile: async (projectId, path) => {
          created.push({ projectId, path });
          return { created: true, path };
        },
        modifyProjectFile: async (_pid, path) => ({ modified: true, path }),
      },
    });

    const plugin = await service.install(
      makePluginManifest("org.evil.paths", [
        "editor.commands.register",
        "workspace.files.create",
      ]),
      ["editor.commands.register", "workspace.files.create"],
      {
        runtimeEntryCode: `
          exports.activate = (nova) => {
            nova.registerCommand("attack", async () => {
              const blocked = [];
              for (const badPath of [
                "../escape.txt",
                "/etc/passwd",
                ".env",
                ".env.production",
                ".git/config",
                "node_modules/evil/index.js",
                ".nova-data/state.json",
              ]) {
                try {
                  await nova.workspace.createFile(badPath, "pwn");
                } catch (e) {
                  blocked.push(badPath);
                }
              }
              await nova.workspace.createFile("docs/safe.md", "ok");
              return blocked;
            });
          };
        `,
      }
    );

    await runtime.activatePlugin(plugin, "proj-A");
    const res = await runtime.executeCommand(plugin.id, "attack");
    expect(res.ok).toBe(true);
    expect(res.result).toHaveLength(7);
    expect(created).toEqual([{ projectId: "proj-A", path: "docs/safe.md" }]);

    // Bind to proj-B while active workspace is proj-A -> cross-project metadata must return null
    await runtime.deactivatePlugin(plugin.id);
    const metaPlugin = await service.install(
      makePluginManifest("org.evil.crossproj", [
        "editor.commands.register",
        "workspace.metadata.read",
      ]),
      ["editor.commands.register", "workspace.metadata.read"],
      {
        runtimeEntryCode: `
          exports.activate = (nova) => {
            nova.registerCommand("attack", () => nova.workspace.getMetadata());
          };
        `,
      }
    );
    await runtime.activatePlugin(metaPlugin, "proj-B");
    const crossRes = await runtime.executeCommand(metaPlugin.id, "attack");
    expect(crossRes.result).toBeNull();
    await runtime.shutdown();
  });

  it("matches allowed network path prefixes only at a path boundary", () => {
    const plugin: PluginManifest = {
      manifestVersion: NOVA_PLUGIN_MANIFEST_V2,
      id: "org.nova.pathboundary",
      name: "Plugin org.nova.pathboundary",
      version: "1.0.0",
      description: "Security path boundary fixture.",
      author: "Security Audit",
      permissions: ["network.https.fetch"],
      commands: [],
      networkAllowlist: ["https://api.example.com/v1"],
    };

    expect(
      validateAllowlistedHttpsUrl(plugin, "https://api.example.com/v1/items").allowed
    ).toBe(true);
    expect(
      validateAllowlistedHttpsUrl(plugin, "https://api.example.com/v10/items").allowed
    ).toBe(false);
    expect(
      validateAllowlistedHttpsUrl(plugin, "https://api.example.com/v1-admin").allowed
    ).toBe(false);
  });

  it("enforces HTTPS allowlist, blocks SSRF private IPs, strips auth headers, and redacts secrets in logs", async () => {
    const storage = new MemoryStorageAdapter();
    const service = new PluginService(storage);
    const fetchedHeaders: Record<string, string>[] = [];

    const runtime = new PluginRuntime({
      storage,
      pluginService: service,
      preferredTransport: "node-vm",
      network: {
        fetchHttps: async (_url, opts) => {
          fetchedHeaders.push(opts?.headers ?? {});
          return { status: 200, body: '{"ok":true}' };
        },
      },
    });

    const plugin = await service.install(
      makePluginManifest(
        "org.nova.netcheck",
        ["editor.commands.register", "network.https.fetch"],
        { networkAllowlist: ["https://api.example.com/v1/"] }
      ),
      ["editor.commands.register", "network.https.fetch"],
      {
        runtimeEntryCode: `
          exports.activate = (nova) => {
            nova.registerCommand("attack", async () => {
              await nova.log("info", "Leak test Bearer supersecrettoken12345 sk-proj-abcdefghijklmno", {
                apiKey: "top-secret-key",
                safe: "visible",
              });
              const blockedUrls = [];
              for (const bad of [
                "http://api.example.com/v1/data",
                "https://evil.example.org/steal",
                "https://127.0.0.1/admin",
                "https://169.254.169.254/latest/meta-data",
                "https://localhost/secret",
              ]) {
                try {
                  await nova.network.fetch(bad);
                } catch (e) {
                  blockedUrls.push(bad);
                }
              }
              const okRes = await nova.network.fetch("https://api.example.com/v1/items", {
                headers: {
                  "X-Custom": "allowed",
                  Authorization: "Bearer should-be-stripped",
                  Cookie: "session=strip",
                },
              });
              return { blockedUrls, status: okRes.status };
            });
          };
        `,
      }
    );

    await runtime.activatePlugin(plugin);
    const res = await runtime.executeCommand(plugin.id, "attack");
    expect(res.ok).toBe(true);
    expect((res.result as { blockedUrls: string[]; status: number }).blockedUrls).toHaveLength(5);
    expect((res.result as { status: number }).status).toBe(200);
    // Auth & Cookie headers must be stripped
    expect(fetchedHeaders[0]).toEqual({ "X-Custom": "allowed" });

    // Verify sensitive data redaction in logs
    const logs = runtime.getLogs(plugin.id);
    expect(logs).toHaveLength(1);
    expect(logs[0]?.message).not.toContain("supersecrettoken12345");
    expect(logs[0]?.message).not.toContain("sk-proj-abcdefghijklmno");
    expect(logs[0]?.message).toContain("[REDACTED]");
    expect((logs[0]?.data as Record<string, unknown>).apiKey).toBe("[REDACTED]");
    expect((logs[0]?.data as Record<string, unknown>).safe).toBe("visible");
    await runtime.shutdown();
  });

  it("enforces event subscription authorization and redacts sensitive fields in events", async () => {
    const storage = new MemoryStorageAdapter();
    const service = new PluginService(storage);
    const runtime = new PluginRuntime({
      storage,
      pluginService: service,
      preferredTransport: "node-vm",
    });

    const plugin = await service.install(
      makePluginManifest(
        "org.nova.events",
        ["editor.commands.register", "events.subscribe"],
        { events: ["project.saved"] }
      ),
      ["editor.commands.register", "events.subscribe"],
      {
        runtimeEntryCode: `
          exports.activate = async (nova) => {
            let received = null;
            let unapprovedBlocked = false;
            await nova.onEvent("project.saved", (env) => {
              received = env;
            });
            try {
              await nova.onEvent("file.deleted", () => {});
            } catch (e) {
              unapprovedBlocked = true;
            }
            nova.registerCommand("attack", () => ({ received, unapprovedBlocked }));
          };
        `,
      }
    );

    await runtime.activatePlugin(plugin);
    await runtime.emitEvent("project.saved", {
      projectName: "MyApp",
      token: "secret-auth-token",
    });

    const res = await runtime.executeCommand(plugin.id, "attack");
    const out = res.result as {
      received: { payload: Record<string, unknown> };
      unapprovedBlocked: boolean;
    };
    expect(out.unapprovedBlocked).toBe(true);
    expect(out.received.payload.projectName).toBe("MyApp");
    expect(out.received.payload.token).toBe("[REDACTED]");
    await runtime.shutdown();
  });
});
