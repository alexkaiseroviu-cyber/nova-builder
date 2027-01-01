import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  assertSdkCompatible,
  createPluginLogger,
  createTestPluginHost,
  defineNovaPlugin,
  getWorkspaceContext,
  isSdkCompatible,
  registerAction,
  registerCommand,
  registerPanel,
  subscribeToEvent,
} from "../../packages/nova-plugin-sdk/src/index";
import { MemoryStorageAdapter } from "../core/storage/memoryAdapter";
import { PluginService } from "../core/plugins/pluginService";
import { PluginRuntime } from "../core/plugins/runtime/pluginRuntime";
import { NOVA_PLUGIN_MANIFEST_V2 } from "../core/plugins/contracts";
import { PluginWorkspaceExtensions } from "../components/plugins/PluginUIExtensions";
import { createAppServices } from "../state/appServices";
import { App } from "../App";

describe("NOVA Developer SDK (@nova-builder/plugin-sdk)", () => {
  it("supports defineNovaPlugin, commands, panels, actions, events, logging, and SDK compatibility", async () => {
    expect(isSdkCompatible("^1.0.0", "1.0.0")).toBe(true);
    expect(isSdkCompatible("^2.0.0", "1.0.0")).toBe(false);
    expect(() => assertSdkCompatible("^2.0.0", "1.0.0")).toThrow(/SDK/);

    const plugin = defineNovaPlugin({
      manifest: {
        manifestVersion: 2,
        id: "org.example.sdk-demo",
        name: "SDK Demo",
        version: "1.0.0",
        description: "Demo plugin using official SDK.",
        author: "Dev",
        sdkVersion: "^1.0.0",
        permissions: [
          "workspace.metadata.read",
          "editor.commands.register",
          "editor.panels.register",
          "ui.toolbar.register",
          "events.subscribe",
        ],
        commands: [
          {
            id: "summarize",
            name: "Summarize",
            description: "Summarizes project.",
            action: { type: "runtime-handler", handler: "summarize" },
          },
        ],
      },
      async activate(ctx) {
        const logger = createPluginLogger(ctx);
        await logger.info("SDK plugin activated");
        registerCommand(ctx, "summarize", async () => {
          const ws = await getWorkspaceContext(ctx);
          return ws?.name ?? "none";
        });
        await registerPanel(ctx, {
          id: "summary-panel",
          point: "project-inspector",
          title: "Summary",
          blocks: [{ type: "heading", text: "Inspector" }],
        });
        await registerAction(ctx, {
          id: "toolbar-btn",
          point: "toolbar-command",
          title: "Run Summary",
          commandId: "summarize",
        });
        await subscribeToEvent(ctx, "project.saved", async () => {
          await logger.info("Saw save");
        });
      },
    });

    const host = createTestPluginHost({
      pluginId: plugin.manifest.id,
      grantedCapabilities: plugin.manifest.permissions,
      workspace: {
        projectId: "p1",
        name: "TestProject",
        template: "vite-react",
        filePaths: ["src/App.tsx"],
      },
    });

    await plugin.activate(host.context);
    expect(await host.invokeCommand("summarize")).toBe("TestProject");
    expect(host.registeredUI).toHaveLength(2);
    await host.emitEvent("project.saved", {});
    expect(host.logs).toHaveLength(2);
  });
});

describe("UI Extension Framework & Plugin Studio Phase 13 Tabs", () => {
  it("renders controlled declarative plugin UI blocks safely without executing injected HTML", async () => {
    const user = userEvent.setup();
    const storage = new MemoryStorageAdapter();
    const service = new PluginService(storage);
    const runtime = new PluginRuntime({
      storage,
      pluginService: service,
      preferredTransport: "node-vm",
    });

    const plugin = await service.install(
      {
        manifestVersion: NOVA_PLUGIN_MANIFEST_V2,
        id: "org.nova.uiext",
        name: "UI Extension Plugin",
        version: "1.0.0",
        description: "Contributes a safe declarative panel.",
        author: "NOVA",
        sdkVersion: "^1.0.0",
        entry: "index.js",
        permissions: ["editor.panels.register", "ui.toolbar.register", "editor.commands.register"],
        commands: [
          {
            id: "ping",
            name: "Ping",
            description: "Ping",
            action: { type: "runtime-handler", handler: "ping" },
          },
        ],
      },
      ["editor.panels.register", "ui.toolbar.register", "editor.commands.register"],
      {
        runtimeEntryCode: `
          exports.activate = async (nova) => {
            nova.registerCommand("ping", () => "ok");
            await nova.ui.register({
              id: "info-panel",
              point: "editor-panel",
              title: "Safe Panel",
              blocks: [
                { type: "text", text: "<img src=x onerror=alert(1)>" },
                { type: "action-button", label: "Trigger Ping", commandId: "ping" }
              ]
            });
          };
        `,
      }
    );

    await runtime.activatePlugin(plugin);
    render(<PluginWorkspaceExtensions runtime={runtime} />);

    await user.click(screen.getByRole("button", { name: "Safe Panel" }));
    const drawer = screen.getByTestId("plugin-panel-drawer");
    // HTML string must be rendered as literal escaped text, never as an <img> DOM element
    expect(drawer.querySelector("img")).toBeNull();
    expect(screen.getByText("<img src=x onerror=alert(1)>")).toBeInTheDocument();
    await runtime.shutdown();
  });

  it("navigates Marketplace and Developer Studio tabs and tests a plugin inside the isolated runtime", async () => {
    const user = userEvent.setup();
    const services = createAppServices(new MemoryStorageAdapter());
    render(<App services={services} />);

    await user.click(await screen.findByRole("button", { name: /^Plugins$/i }));
    await user.click(screen.getByRole("tab", { name: "Marketplace" }));
    expect(
      await screen.findByText(/Provider-Independent Marketplace Foundation/i)
    ).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Developer Studio" }));
    await user.click(screen.getByRole("button", { name: /Validate & Package/i }));
    expect(
      await screen.findByText(/Validated and packaged org.example.workspace-inspector/i)
    ).toBeInTheDocument();
  });
});
