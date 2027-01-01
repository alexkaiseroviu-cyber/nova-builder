import { useState, type ChangeEvent } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FileUp,
  Package,
  Play,
  Power,
  Puzzle,
  Trash2,
} from "lucide-react";
import {
  canRunPluginCommand,
  PLUGIN_PERMISSION_LABELS,
  type InstalledPlugin,
  type PluginCommand,
  type PluginManifest,
  type PluginPermission,
} from "../../core/plugins/contracts";
import {
  PluginManifestValidationError,
  validatePluginManifest,
} from "../../core/plugins/manifestValidator";
import { useApp } from "../../state/appServices";
import { ErrorBanner } from "../common/ErrorBanner";
import { PluginMarketplaceTab } from "./PluginMarketplaceTab";
import { PluginDeveloperStudioTab } from "./PluginDeveloperStudioTab";

const MAX_IMPORT_BYTES = 256 * 1024;

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "The plugin operation failed.";
}

export function PluginsView() {
  const {
    plugins,
    activeProject,
    installPlugin,
    setPluginEnabled,
    uninstallPlugin,
    updatePluginPermissions,
    pluginRuntime,
    createFile,
  } = useApp();
  const [source, setSource] = useState("");
  const [preview, setPreview] = useState<PluginManifest | null>(null);
  const [grants, setGrants] = useState<PluginPermission[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [activeTab, setActiveTab] = useState<"installed" | "marketplace" | "developer">("installed");
  const [commandResults, setCommandResults] = useState<Record<string, string>>({});

  const handleFileImport = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > MAX_IMPORT_BYTES) {
      setError(`Plugin manifest exceeds the ${MAX_IMPORT_BYTES}-byte import limit.`);
      return;
    }
    try {
      setSource(await file.text());
      setPreview(null);
      setGrants([]);
      setError(null);
      setNotice(null);
    } catch {
      setError("The selected plugin manifest could not be read.");
    }
  };

  const handlePreview = () => {
    setError(null);
    setNotice(null);
    try {
      const parsed: unknown = JSON.parse(source);
      const checked = validatePluginManifest(parsed);
      setPreview(checked);
      setGrants([]);
    } catch (err) {
      setPreview(null);
      setGrants([]);
      setError(
        err instanceof PluginManifestValidationError
          ? err.message
          : getErrorMessage(err)
      );
    }
  };

  const toggleGrant = (permission: PluginPermission, granted: boolean) => {
    setGrants((current) =>
      granted
        ? [...current, permission]
        : current.filter((item) => item !== permission)
    );
  };

  const handleInstall = async () => {
    if (!preview) return;
    setWorking(true);
    setError(null);
    setNotice(null);
    try {
      const installed = await installPlugin(preview, grants);
      setNotice(`Installed ${installed.manifest.name} and granted its requested permissions.`);
      setSource("");
      setPreview(null);
      setGrants([]);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setWorking(false);
    }
  };

  const handleToggle = async (plugin: InstalledPlugin) => {
    setWorking(true);
    setError(null);
    try {
      const updated = await setPluginEnabled(plugin.id, !plugin.enabled);
      if (!updated.enabled) {
        await pluginRuntime.deactivatePlugin(plugin.id);
      } else if (updated.runtimeEntryCode) {
        await pluginRuntime.activatePlugin(updated, activeProject?.id);
      }
      setNotice(`${plugin.manifest.name} ${plugin.enabled ? "disabled" : "enabled"}.`);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setWorking(false);
    }
  };

  const handleUninstall = async (plugin: InstalledPlugin) => {
    if (
      !window.confirm(
        `Uninstall ${plugin.manifest.name}? Its installed manifest and grants will be removed.`
      )
    ) {
      return;
    }
    setWorking(true);
    setError(null);
    try {
      await uninstallPlugin(plugin.id);
      setNotice(`Uninstalled ${plugin.manifest.name}.`);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setWorking(false);
    }
  };

  const handleRunCommand = async (
    plugin: InstalledPlugin,
    command: PluginCommand
  ) => {
    if (!canRunPluginCommand(plugin, command)) {
      setError("This command is disabled or its required permission has not been granted.");
      return;
    }

    setError(null);
    setNotice(null);
    try {
      if (command.action.type === "runtime-handler") {
        const execution = await pluginRuntime.executeCommand(plugin.id, command.id);
        const text = execution.ok
          ? JSON.stringify(execution.result ?? null, null, 2)
          : execution.error ?? "Command failed.";
        setCommandResults((current) => ({
          ...current,
          [`${plugin.id}:${command.id}`]: text,
        }));
        if (execution.ok) {
          setNotice(`Ran ${command.name} in the isolated plugin runtime (${execution.durationMs}ms).`);
        } else {
          setError(execution.error ?? "Runtime command failed.");
        }
        return;
      }

      switch (command.action.type) {
        case "create-file":
          if (!activeProject) {
            throw new Error("Open a project before running this file-creation command.");
          }
          await createFile(
            activeProject.id,
            command.action.path,
            command.action.content
          );
          setNotice(`Created ${command.action.path} in ${activeProject.name}.`);
          break;
        case "copy-text":
          if (!navigator.clipboard?.writeText) {
            throw new Error("Clipboard access is unavailable in this browser context.");
          }
          await navigator.clipboard.writeText(command.action.text);
          setNotice(`Copied text from ${plugin.manifest.name}.`);
          break;
        case "open-url":
          window.open(command.action.url, "_blank", "noopener,noreferrer");
          setNotice(`Opened link from ${plugin.manifest.name}.`);
          break;
      }
    } catch (err) {
      setError(getErrorMessage(err));
    }
  };

  const allPermissionsGranted =
    preview !== null &&
    preview.permissions.every((permission) => grants.includes(permission));
  const duplicatePlugin =
    preview !== null && plugins.some((plugin) => plugin.id === preview.id);

  return (
    <main className="mx-auto w-full max-w-6xl space-y-7 px-4 py-8 sm:px-6">
      <header className="border-b border-slate-800 pb-5">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-indigo-500/30 bg-indigo-500/10 text-indigo-300">
            <Puzzle className="h-5 w-5" aria-hidden="true" />
          </span>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-white">
              Plugin Studio
            </h1>
            <div className="mt-3 flex flex-wrap gap-2" role="tablist" aria-label="Plugin Studio sections">
          {(
            [
              ["installed", "Installed & Install"],
              ["marketplace", "Marketplace"],
              ["developer", "Developer Studio"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={activeTab === id}
              onClick={() => setActiveTab(id)}
              className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                activeTab === id
                  ? "border-indigo-500/50 bg-indigo-600/20 text-white"
                  : "border-slate-800 bg-slate-900/70 text-slate-400 hover:text-slate-200"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="mt-2 text-sm text-slate-400">
              Install, authorize, and manage NOVA BUILDER extensions.
            </p>
          </div>
        </div>
      </header>

      {activeTab === "marketplace" ? (
        <PluginMarketplaceTab />
      ) : activeTab === "developer" ? (
        <PluginDeveloperStudioTab />
      ) : (
        <>
      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
      {notice && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-950/20 px-4 py-3 text-sm text-emerald-200"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          {notice}
        </div>
      )}

      <section className="grid gap-6 lg:grid-cols-[minmax(0,1.1fr)_minmax(320px,0.9fr)]">
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-white">
                Installed Plugins
              </h2>
              <p className="mt-1 text-xs text-slate-400">
                {plugins.length} installed · {plugins.filter((plugin) => plugin.enabled).length} enabled
              </p>
            </div>
          </div>

          {plugins.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-700 bg-slate-900/40 px-5 py-10 text-center">
              <Package className="mx-auto h-8 w-8 text-slate-500" />
              <h3 className="mt-3 text-sm font-semibold text-white">
                No plugins installed
              </h3>
              <p className="mx-auto mt-1 max-w-sm text-xs leading-5 text-slate-400">
                Import a NOVA plugin manifest to add permission-scoped commands to the builder.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {plugins.map((plugin) => (
                <article
                  key={plugin.id}
                  className="rounded-xl border border-slate-800 bg-slate-900/60 p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold text-white">
                          {plugin.manifest.name}
                        </h3>
                        <span className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 font-mono text-[10px] text-slate-400">
                          v{plugin.manifest.version}
                        </span>
                        <span
                          className={`rounded px-2 py-0.5 text-[10px] font-semibold ${plugin.enabled ? "bg-emerald-500/15 text-emerald-300" : "bg-slate-800 text-slate-400"}`}
                        >
                          {plugin.enabled ? "Enabled" : "Disabled"}
                        </span>
                      </div>
                      <p className="mt-1 text-xs leading-5 text-slate-400">
                        {plugin.manifest.description}
                      </p>
                      <p className="mt-1 text-[11px] text-slate-500">
                        {plugin.manifest.id} · by {plugin.manifest.author}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        disabled={working}
                        onClick={() => void handleToggle(plugin)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-700 disabled:opacity-50"
                        aria-label={`${plugin.enabled ? "Disable" : "Enable"} ${plugin.manifest.name}`}
                      >
                        <Power className="h-3.5 w-3.5" />
                        {plugin.enabled ? "Disable" : "Enable"}
                      </button>
                      <button
                        type="button"
                        disabled={working}
                        onClick={() => void handleUninstall(plugin)}
                        className="inline-flex items-center justify-center rounded-lg border border-rose-500/30 bg-rose-500/10 p-2 text-rose-300 transition hover:bg-rose-500/20 disabled:opacity-50"
                        aria-label={`Uninstall ${plugin.manifest.name}`}
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  <div className="mt-4 border-t border-slate-800 pt-3">
                    <p className="text-[10px] font-semibold tracking-wider text-slate-500 uppercase">
                      Authorized capabilities
                    </p>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {plugin.manifest.permissions.map((permission) => {
                        const granted = plugin.grantedPermissions.includes(permission);
                        return (
                          <label
                            key={permission}
                            className="inline-flex items-center gap-1.5 rounded bg-slate-800 px-2 py-1 text-[10px] text-slate-300"
                          >
                            <input
                              type="checkbox"
                              checked={granted}
                              disabled={working}
                              aria-label={`${granted ? "Revoke" : "Grant"} ${permission} for ${plugin.manifest.name}`}
                              onChange={(event) => {
                                const next = event.target.checked
                                  ? [...plugin.grantedPermissions, permission]
                                  : plugin.grantedPermissions.filter((item) => item !== permission);
                                void updatePluginPermissions(plugin.id, next).catch((err: unknown) => {
                                  setError(getErrorMessage(err));
                                });
                              }}
                            />
                            {PLUGIN_PERMISSION_LABELS[permission]}
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  <div className="mt-4 space-y-2">
                    <p className="text-[10px] font-semibold tracking-wider text-slate-500 uppercase">
                      Plugin Commands
                    </p>
                    {plugin.manifest.commands.map((command) => {
                      const runnable = canRunPluginCommand(plugin, command);
                      const needsProject = command.action.type === "create-file";
                      return (
                        <div
                          key={command.id}
                          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2.5"
                        >
                          <div className="min-w-0">
                            <p className="text-xs font-medium text-slate-200">
                              {command.name}
                            </p>
                            <p className="mt-0.5 text-[11px] text-slate-500">
                              {command.description}
                            </p>
                          </div>
                          <button
                            type="button"
                            disabled={working || !runnable || (needsProject && !activeProject)}
                            onClick={() => void handleRunCommand(plugin, command)}
                            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-3 py-1.5 text-[11px] font-semibold text-indigo-200 transition hover:bg-indigo-500/20 disabled:cursor-not-allowed disabled:opacity-40"
                            aria-label={`Run ${command.name}`}
                            title={needsProject && !activeProject ? "Open a project first" : undefined}
                          >
                            <Play className="h-3 w-3" />
                            Run
                          </button>
                          {commandResults[`${plugin.id}:${command.id}`] && (
                            <pre
                              data-testid={`plugin-command-result-${plugin.id}-${command.id}`}
                              className="w-full overflow-x-auto rounded-md border border-slate-800 bg-slate-950 p-2 font-mono text-[11px] text-emerald-300"
                            >
                              {commandResults[`${plugin.id}:${command.id}`]}
                            </pre>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>

        <aside className="h-fit rounded-xl border border-slate-800 bg-slate-900/60 p-5">
          <div className="flex items-center gap-2">
            <FileUp className="h-4 w-4 text-indigo-300" />
            <h2 className="text-sm font-semibold text-white">
              Import Plugin Manifest
            </h2>
          </div>
          <p className="mt-1.5 text-xs leading-5 text-slate-400">
            Import a .nova-plugin.json file or paste a manifest. NOVA validates every command and permission before installation.
          </p>

          <label className="mt-4 flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-slate-700 bg-slate-950/60 px-3 py-3 text-xs font-medium text-slate-300 transition hover:border-indigo-500/50 hover:text-white">
            <FileUp className="h-4 w-4" />
            Choose manifest file
            <input
              type="file"
              accept=".json,.nova-plugin.json,application/json"
              onChange={(event) => void handleFileImport(event)}
              className="sr-only"
            />
          </label>

          <label
            htmlFor="nova-plugin-manifest"
            className="mt-4 block text-xs font-medium text-slate-300"
          >
            Manifest JSON
          </label>
          <textarea
            id="nova-plugin-manifest"
            value={source}
            onChange={(event) => {
              setSource(event.target.value);
              setPreview(null);
              setGrants([]);
            }}
            rows={12}
            spellCheck={false}
            placeholder={'{\n  "manifestVersion": 1,\n  "id": "example.quickstart",\n  ...\n}'}
            className="mt-1.5 w-full resize-y rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-[11px] leading-5 text-slate-200 outline-none transition focus:border-indigo-500"
          />
          <button
            type="button"
            onClick={handlePreview}
            disabled={!source.trim() || working}
            className="mt-3 w-full rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-4 py-2.5 text-xs font-semibold text-indigo-200 transition hover:bg-indigo-500/25 disabled:opacity-40"
          >
            Validate &amp; Preview
          </button>

          {preview && (
            <div className="mt-4 rounded-lg border border-slate-700 bg-slate-950/70 p-3">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-sm font-semibold text-white">
                    {preview.name}
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    {preview.id} · v{preview.version}
                  </p>
                </div>
                <span className="rounded bg-emerald-500/15 px-2 py-1 text-[10px] font-semibold text-emerald-300">
                  Valid manifest
                </span>
              </div>
              <p className="mt-2 text-xs leading-5 text-slate-400">
                {preview.description}
              </p>
              <div className="mt-3 border-t border-slate-800 pt-3">
                <p className="text-[10px] font-semibold tracking-wider text-slate-500 uppercase">
                  Permissions required
                </p>
                <div className="mt-2 space-y-2">
                  {preview.permissions.length === 0 ? (
                    <p className="text-xs text-slate-500">No permissions requested.</p>
                  ) : (
                    preview.permissions.map((permission) => (
                      <label key={permission} className="flex items-start gap-2 text-xs text-slate-300">
                        <input
                          type="checkbox"
                          checked={grants.includes(permission)}
                          onChange={(event) => toggleGrant(permission, event.target.checked)}
                          className="mt-0.5 accent-indigo-500"
                        />
                        <span>{PLUGIN_PERMISSION_LABELS[permission]}</span>
                      </label>
                    ))
                  )}
                </div>
              </div>
              {duplicatePlugin && (
                <p className="mt-3 flex items-center gap-1.5 text-xs text-amber-300">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  This plugin ID is already installed.
                </p>
              )}
              <button
                type="button"
                onClick={() => void handleInstall()}
                disabled={working || duplicatePlugin || !allPermissionsGranted}
                className="mt-4 w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {working ? "Installing..." : "Install & Enable Plugin"}
              </button>
              {preview.permissions.length > 0 && !allPermissionsGranted && (
                <p className="mt-2 text-[10px] leading-4 text-slate-500">
                  Approve every declared permission to activate this plugin. You can disable it at any time.
                </p>
              )}
            </div>
          )}
        </aside>
      </section>

      <section className="rounded-xl border border-amber-500/20 bg-amber-950/10 p-4">
        <div className="flex items-start gap-2.5">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
          <div>
            <h2 className="text-xs font-semibold text-amber-200">
              Plugin security model
            </h2>
            <p className="mt-1 text-xs leading-5 text-slate-400">
              Phase 12 plugins use validated JSON manifests and a fixed command set. NOVA does not execute imported JavaScript, load remote code, or give plugins arbitrary filesystem or shell access. Each command is checked against the permissions granted during installation.
            </p>
            <p className="mt-1 text-xs text-slate-500">
              File-creation commands require an open project. HTTPS links and clipboard writes are performed only after a direct user action.
            </p>
          </div>
        </div>
      </section>
            </>
      )}
    </main>
  );
}
