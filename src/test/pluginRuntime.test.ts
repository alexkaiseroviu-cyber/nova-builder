import { describe, expect, it } from "vitest";
import { MemoryStorageAdapter } from "../core/storage/memoryAdapter";
import { PluginService } from "../core/plugins/pluginService";
import { PluginRuntime } from "../core/plugins/runtime/pluginRuntime";
import {
  PluginCapabilityDeniedError,
  PluginCompatibilityError,
} from "../core/plugins/runtime/pluginRuntimeErrors";
import { NOVA_PLUGIN_MANIFEST_V2 } from "../core/plugins/contracts";

function makeV2Manifest(overrides: Record<string, unknown> = {}) {
  return {
    manifestVersion: NOVA_PLUGIN_MANIFEST_V2,
    id: "org.nova.runtime-test",
    name: "Runtime Test Plugin",
    version: "1.0.0",
    description: "Tests isolated runtime lifecycle and execution.",
    author: "NOVA Tests",
    sdkVersion: "^1.0.0",
    entry: "index.js",
    permissions: [
      "editor.commands.register",
      "workspace.metadata.read",
      "storage.plugin.rw",
      "events.subscribe",
    ],
    events: ["project.opened"],
    commands: [
      {
        id: "ping",
        name: "Ping",
        description: "Returns pong and workspace name.",
        action: { type: "runtime-handler", handler: "ping" },
      },
    ],
    ...overrides,
  };
}

describe("PluginRuntime — lifecycle, commands, cancellation, timeouts & limits", () => {
  it("initializes, activates, executes commands, and shuts down cleanly", async () => {
    const storage = new MemoryStorageAdapter();
    const service = new PluginService(storage);
    const runtime = new PluginRuntime({
      storage,
      pluginService: service,
      preferredTransport: "node-vm",
      workspace: {
        getActiveProjectMetadata: async () => ({
          projectId: "proj-1",
          name: "Demo App",
          template: "vite-react",
          filePaths: ["src/App.tsx", ".env.local"],
        }),
        createProjectFile: async (_pid, path) => ({ created: true, path }),
        modifyProjectFile: async (_pid, path) => ({ modified: true, path }),
      },
    });

    const entryCode = `
      exports.activate = async function(nova) {
        nova.registerCommand("ping", async (payload) => {
          const meta = await nova.workspace.getMetadata();
          await nova.storage.set("lastPing", String(payload.tag || "ok"));
          return { pong: true, project: meta.name, files: meta.filePaths };
        });
      };
    `;

    const installed = await service.install(
      makeV2Manifest(),
      [
        "editor.commands.register",
        "workspace.metadata.read",
        "storage.plugin.rw",
        "events.subscribe",
      ],
      { runtimeEntryCode: entryCode }
    );

    await runtime.initialize();
    expect(runtime.isInitialized()).toBe(true);
    expect(runtime.lifecycle.getState(installed.id)).toBe("active");

    const res = await runtime.executeCommand(installed.id, "ping", { tag: "v1" });
    expect(res.ok).toBe(true);
    expect(res.result).toEqual({
      pong: true,
      project: "Demo App",
      // Restricted .env.local must be stripped from metadata
      files: ["src/App.tsx"],
    });
    expect(await storage.getPluginStorageValue(installed.id, "lastPing")).toBe("v1");

    await runtime.shutdown();
    expect(runtime.isInitialized()).toBe(false);
    expect(runtime.lifecycle.getState(installed.id)).toBe("unloaded");
  });

  it("rejects incompatible SDK versions during activation", async () => {
    const storage = new MemoryStorageAdapter();
    const service = new PluginService(storage);
    const runtime = new PluginRuntime({
      storage,
      pluginService: service,
      preferredTransport: "node-vm",
    });

    const installed = await service.install(
      makeV2Manifest({ id: "org.nova.future", sdkVersion: "^2.0.0" }),
      [
        "editor.commands.register",
        "workspace.metadata.read",
        "storage.plugin.rw",
        "events.subscribe",
      ],
      { runtimeEntryCode: "exports.activate = () => {};" }
    );

    await expect(runtime.activatePlugin(installed)).rejects.toThrow(
      PluginCompatibilityError
    );
    expect(runtime.lifecycle.getState(installed.id)).toBe("faulted");
  });

  it("terminates synchronous infinite loops via CPU execution timeout", async () => {
    const storage = new MemoryStorageAdapter();
    const service = new PluginService(storage);
    const runtime = new PluginRuntime({
      storage,
      pluginService: service,
      preferredTransport: "node-vm",
      resourceLimits: { executionTimeoutMs: 120 },
    });

    const installed = await service.install(
      makeV2Manifest({
        id: "org.nova.looper",
        permissions: ["editor.commands.register"],
        events: undefined,
      }),
      ["editor.commands.register"],
      {
        runtimeEntryCode: `
          exports.activate = function(nova) {
            nova.registerCommand("ping", function() {
              while (true) {}
            });
          };
        `,
      }
    );

    await runtime.activatePlugin(installed);
    const res = await runtime.executeCommand(installed.id, "ping");
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/timed out|timeout/i);
    await runtime.shutdown();
  });

  it("supports execution cancellation via AbortSignal", async () => {
    const storage = new MemoryStorageAdapter();
    const service = new PluginService(storage);
    const runtime = new PluginRuntime({
      storage,
      pluginService: service,
      preferredTransport: "node-vm",
      resourceLimits: { executionTimeoutMs: 5000 },
    });

    const installed = await service.install(
      makeV2Manifest({
        id: "org.nova.slow",
        permissions: ["editor.commands.register"],
        events: undefined,
      }),
      ["editor.commands.register"],
      {
        runtimeEntryCode: `
          exports.activate = function(nova) {
            nova.registerCommand("ping", () => new Promise(() => {}));
          };
        `,
      }
    );

    await runtime.activatePlugin(installed);
    const controller = new AbortController();
    setTimeout(() => controller.abort("User cancelled"), 40);

    const res = await runtime.executeCommand(
      installed.id,
      "ping",
      {},
      controller.signal
    );
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/cancel/i);
    await runtime.shutdown();
  });

  it("immediately invalidates runtime grants when permissions are revoked", async () => {
    const storage = new MemoryStorageAdapter();
    const service = new PluginService(storage);
    const runtime = new PluginRuntime({
      storage,
      pluginService: service,
      preferredTransport: "node-vm",
    });

    const installed = await service.install(
      makeV2Manifest({
        id: "org.nova.revocable",
        permissions: ["editor.commands.register", "storage.plugin.rw"],
        events: undefined,
      }),
      ["editor.commands.register", "storage.plugin.rw"],
      {
        runtimeEntryCode: `
          exports.activate = function(nova) {
            nova.registerCommand("ping", async () => {
              await nova.storage.set("k", "v");
              return "saved";
            });
          };
        `,
      }
    );

    await runtime.activatePlugin(installed);
    const first = await runtime.executeCommand(installed.id, "ping");
    expect(first.ok).toBe(true);

    // Revoke storage.plugin.rw live without restarting the runtime
    await service.updatePermissions(installed.id, ["editor.commands.register"]);
    const second = await runtime.executeCommand(installed.id, "ping");
    expect(second.ok).toBe(false);
    expect(second.error).toMatch(/does not hold active grant|denied/i);

    // Revoke command execution capability too
    await service.updatePermissions(installed.id, []);
    await expect(runtime.executeCommand(installed.id, "ping")).rejects.toThrow(
      PluginCapabilityDeniedError
    );
    await runtime.shutdown();
  });

  it("isolates faults so a crashing plugin does not affect healthy plugins", async () => {
    const storage = new MemoryStorageAdapter();
    const service = new PluginService(storage);
    const runtime = new PluginRuntime({
      storage,
      pluginService: service,
      preferredTransport: "node-vm",
    });

    await service.install(
      makeV2Manifest({
        id: "org.nova.broken",
        permissions: ["editor.commands.register"],
        events: undefined,
      }),
      ["editor.commands.register"],
      { runtimeEntryCode: 'throw new Error("boom on init");' }
    );

    const healthy = await service.install(
      makeV2Manifest({
        id: "org.nova.healthy",
        permissions: ["editor.commands.register"],
        events: undefined,
      }),
      ["editor.commands.register"],
      {
        runtimeEntryCode: `
          exports.activate = (nova) => {
            nova.registerCommand("ping", () => "still-alive");
          };
        `,
      }
    );

    await runtime.initialize();
    expect(runtime.lifecycle.getState("org.nova.broken")).toBe("faulted");
    expect(runtime.lifecycle.getState(healthy.id)).toBe("active");

    const res = await runtime.executeCommand(healthy.id, "ping");
    expect(res.ok).toBe(true);
    expect(res.result).toBe("still-alive");
    await runtime.shutdown();
  });
});
