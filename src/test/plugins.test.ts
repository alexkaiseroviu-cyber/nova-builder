import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { App } from "../App";
import {
  canRunPluginCommand,
  type InstalledPlugin,
} from "../core/plugins/contracts";
import {
  PluginAlreadyInstalledError,
  PluginPermissionError,
  PluginService,
} from "../core/plugins/pluginService";
import {
  PluginManifestValidationError,
  validatePluginManifest,
} from "../core/plugins/manifestValidator";
import { IndexedDBStorageAdapter } from "../core/storage/indexedDbAdapter";
import { MemoryStorageAdapter } from "../core/storage/memoryAdapter";
import { createAppServices } from "../state/appServices";

const validManifest = {
  manifestVersion: 1,
  id: "org.nova.quickstart",
  name: "Quickstart Kit",
  version: "1.0.0",
  description: "Creates a starter file in the active project.",
  author: "NOVA Community",
  permissions: ["workspace.files.write"],
  commands: [
    {
      id: "create-readme",
      name: "Create README",
      description: "Adds a project README with a starter outline.",
      action: {
        type: "create-file",
        path: "docs/README.md",
        content: "# Project Notes\\n\\nCreated by NOVA BUILDER.",
      },
    },
  ],
} as const;

function uniqueDbName(): string {
  return `nova-plugin-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

describe("NOVA plugin manifest validation", () => {
  it("accepts and normalizes a valid declarative plugin manifest", () => {
    const checked = validatePluginManifest(validManifest);
    expect(checked.id).toBe("org.nova.quickstart");
    expect(checked.commands[0]?.action.type).toBe("create-file");
  });

  it("rejects project path traversal and protected workspace paths", () => {
    for (const path of ["../.env", ".env", ".git/config", "node_modules/pkg/index.js", ".nova-data/state"]) {
      const unsafe = {
        ...validManifest,
        commands: [{
          ...validManifest.commands[0],
          action: { type: "create-file", path, content: "DO_NOT_WRITE" },
        }],
      };
      expect(() => validatePluginManifest(unsafe)).toThrow(PluginManifestValidationError);
    }
  });

  it("rejects unsafe and non-HTTPS external URLs", () => {
    const unsafe = {
      ...validManifest,
      permissions: ["external.open"],
      commands: [{
        id: "open-link",
        name: "Open Link",
        description: "Opens a link.",
        action: { type: "open-url", url: "javascript:alert(1)" },
      }],
    };
    expect(() => validatePluginManifest(unsafe)).toThrow(PluginManifestValidationError);
  });

  it("requires every command capability to be declared", () => {
    const missingPermission = { ...validManifest, permissions: [] };
    expect(() => validatePluginManifest(missingPermission)).toThrow(/requires the declared permission/);
  });

  it("rejects duplicate command IDs and unsupported action types", () => {
    const duplicate = {
      ...validManifest,
      commands: [
        validManifest.commands[0],
        { ...validManifest.commands[0], name: "Second Command" },
      ],
    };
    expect(() => validatePluginManifest(duplicate)).toThrow(/Duplicate command id/);

    const unsupported = {
      ...validManifest,
      commands: [{
        id: "run-code",
        name: "Run Code",
        description: "Must not execute arbitrary code.",
        action: { type: "run-javascript", source: "alert(1)" },
      }],
    };
    expect(() => validatePluginManifest(unsupported)).toThrow(/unsupported action type/);
  });

  it("rejects non-HTTPS homepages and oversized command payloads", () => {
    expect(() => validatePluginManifest({ ...validManifest, homepage: "http://example.com" })).toThrow(/HTTPS/);
    const oversized = {
      ...validManifest,
      commands: [{
        ...validManifest.commands[0],
        action: { type: "create-file", path: "notes.txt", content: "x".repeat(128 * 1024 + 1) },
      }],
    };
    expect(() => validatePluginManifest(oversized)).toThrow(/no larger than/);
  });
});

describe("PluginService lifecycle and persistence", () => {
  it("installs, lists, disables, re-enables, and uninstalls a plugin", async () => {
    const storage = new MemoryStorageAdapter();
    const service = new PluginService(storage);
    const installed = await service.install(validManifest, ["workspace.files.write"]);

    expect(installed.enabled).toBe(true);
    expect((await service.listInstalled()).map((plugin) => plugin.id)).toEqual(["org.nova.quickstart"]);

    const disabled = await service.setEnabled(installed.id, false);
    expect(disabled.enabled).toBe(false);
    expect(service.registry.get(installed.id)?.enabled).toBe(false);

    const enabled = await service.setEnabled(installed.id, true);
    expect(enabled.enabled).toBe(true);

    await service.uninstall(installed.id);
    expect(await storage.getPlugin(installed.id)).toBeNull();
    expect(service.registry.get(installed.id)).toBeNull();
  });

  it("requires explicit consent for every declared permission and rejects duplicate installs", async () => {
    const service = new PluginService(new MemoryStorageAdapter());
    await expect(service.install(validManifest, [])).rejects.toThrow(PluginPermissionError);
    await service.install(validManifest, ["workspace.files.write"]);
    await expect(service.install(validManifest, ["workspace.files.write"])).rejects.toThrow(PluginAlreadyInstalledError);
  });

  it("persists plugin installations across IndexedDB adapter instances", async () => {
    const dbName = uniqueDbName();
    const first = new IndexedDBStorageAdapter(dbName);
    const service = new PluginService(first);
    await service.install(validManifest, ["workspace.files.write"]);
    await first.close();

    const second = new IndexedDBStorageAdapter(dbName);
    const records = await second.listPlugins();
    expect(records).toHaveLength(1);
    expect(records[0]?.manifest.id).toBe("org.nova.quickstart");
    await second.close();
  });
});

describe("Plugin Studio UI", () => {
  it("validates a manifest and installs it only after explicit permission approval", async () => {
    const user = userEvent.setup();
    const services = createAppServices(new MemoryStorageAdapter());
    render(<App services={services} />);

    await user.click(await screen.findByRole("button", { name: /^Plugins$/i }));
    expect(await screen.findByRole("heading", { name: "Plugin Studio" })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Manifest JSON"), {
      target: { value: JSON.stringify(validManifest) },
    });
    await user.click(screen.getByRole("button", { name: /Validate & Preview/i }));
    await user.click(screen.getByRole("checkbox", { name: /Create files in the active project/i }));
    await user.click(screen.getByRole("button", { name: /Install & Enable Plugin/i }));

    expect(await screen.findByRole("heading", { name: "Quickstart Kit" })).toBeInTheDocument();
    const installed = await services.pluginService.listInstalled();
    expect(installed).toHaveLength(1);
    expect(installed[0]?.grantedPermissions).toEqual(["workspace.files.write"]);
  });

  it("re-checks enabled state and granted capability before command execution", () => {
    const record: InstalledPlugin = {
      id: "org.nova.quickstart",
      manifest: validatePluginManifest(validManifest),
      enabled: false,
      grantedPermissions: ["workspace.files.write"],
      installedAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
    };
    const command = record.manifest.commands[0]!;
    expect(canRunPluginCommand(record, command)).toBe(false);
    expect(canRunPluginCommand({ ...record, enabled: true }, command)).toBe(true);
  });
});
