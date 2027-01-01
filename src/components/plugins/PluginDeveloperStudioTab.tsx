import { useRef, useState } from "react";
import {
  CheckCircle2,
  Download,
  FolderPlus,
  Package,
  Play,
  Terminal,
} from "lucide-react";
import { listAllCapabilities } from "../../core/plugins/capabilities";
import {
  NOVA_PLUGIN_MANIFEST_V2,
  NOVA_PLUGIN_SDK_VERSION,
  type InstalledPlugin,
  type PluginPermission,
} from "../../core/plugins/contracts";
import { validatePluginManifest } from "../../core/plugins/manifestValidator";
import type { NovaPluginPackage } from "../../core/plugins/packaging/packageContract";
import { createPluginPackage } from "../../core/plugins/packaging/packageManager";
import type { PluginLogEntry } from "../../core/plugins/runtime/pluginContext";
import { useApp } from "../../state/appServices";
import { ErrorBanner } from "../common/ErrorBanner";

const DEFAULT_ENTRY_CODE = `exports.activate = async function activate(nova) {
  await nova.log("info", "Plugin activated inside isolated sandbox", {
    pluginId: nova.pluginId,
    sdkVersion: nova.sdkVersion,
  });

  nova.registerCommand("inspect-workspace", async () => {
    const meta = await nova.workspace.getMetadata();
    await nova.log("info", "Inspected workspace metadata", meta);
    return {
      project: meta ? meta.name : "No active project",
      fileCount: meta ? meta.filePaths.length : 0,
    };
  });
};
`;

export function PluginDeveloperStudioTab() {
  const {
    activeProject,
    pluginRuntime,
    localCatalogProvider,
    createFile,
  } = useApp();

  const [pluginId, setPluginId] = useState("org.example.workspace-inspector");
  const [name, setName] = useState("Workspace Inspector");
  const [version, setVersion] = useState("1.0.0");
  const [author, setAuthor] = useState("Plugin Developer");
  const [description, setDescription] = useState(
    "Inspects active project metadata inside NOVA BUILDER's isolated plugin runtime."
  );
  const [selectedCaps, setSelectedCaps] = useState<PluginPermission[]>([
    "workspace.metadata.read",
    "editor.commands.register",
  ]);
  const [entryCode, setEntryCode] = useState(DEFAULT_ENTRY_CODE);
  const [logs, setLogs] = useState<PluginLogEntry[]>([]);
  const [lastResult, setLastResult] = useState<string | null>(null);
  const [builtPackage, setBuiltPackage] = useState<NovaPluginPackage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const testAbortRef = useRef<AbortController | null>(null);

  const capabilities = listAllCapabilities();

  const toggleCap = (cap: PluginPermission) => {
    setSelectedCaps((cur) =>
      cur.includes(cap) ? cur.filter((c) => c !== cap) : [...cur, cap]
    );
  };

  const buildManifestObject = () => ({
    manifestVersion: NOVA_PLUGIN_MANIFEST_V2,
    id: pluginId.trim(),
    name: name.trim(),
    version: version.trim(),
    description: description.trim(),
    author: author.trim(),
    sdkVersion: `^${NOVA_PLUGIN_SDK_VERSION}`,
    entry: "index.js",
    category: "developer-tools" as const,
    permissions: selectedCaps,
    commands: [
      {
        id: "inspect-workspace",
        name: "Inspect Workspace",
        description: "Runs the sandboxed inspect-workspace command.",
        action: { type: "runtime-handler" as const, handler: "inspect-workspace" },
      },
    ],
  });

  const handleValidateAndPackage = async () => {
    setError(null);
    setNotice(null);
    try {
      const manifest = validatePluginManifest(buildManifestObject());
      const pkg = await createPluginPackage({
        manifest,
        entryCode,
        assets: { "README.md": `# ${manifest.name}\n\n${manifest.description}\n` },
      });
      setBuiltPackage(pkg);
      setNotice(
        `Validated and packaged ${manifest.id}@${manifest.version} (SHA-256: ${pkg.integrity.packageSha256.slice(0, 12)}…).`
      );
    } catch (err: unknown) {
      setBuiltPackage(null);
      setError(err instanceof Error ? err.message : "Validation failed.");
    }
  };

  const handleTestInRuntime = async () => {
    setError(null);
    setNotice(null);
    setLastResult(null);
    try {
      const manifest = validatePluginManifest(buildManifestObject());
      const now = new Date().toISOString();
      const ephemeralPlugin: InstalledPlugin = {
        id: manifest.id,
        manifest,
        enabled: true,
        grantedPermissions: [...manifest.permissions],
        installedAt: now,
        updatedAt: now,
        source: "developer-studio",
        trustStatus: "unsigned",
        runtimeEntryCode: entryCode,
      };
      pluginRuntime.clearLogs(manifest.id);
      await pluginRuntime.activatePlugin(ephemeralPlugin, activeProject?.id);
      const controller = new AbortController();
      testAbortRef.current = controller;
      setTesting(true);
      const exec = await pluginRuntime.executeCommand(
        manifest.id,
        "inspect-workspace",
        {},
        controller.signal
      );
      setLogs(pluginRuntime.getLogs(manifest.id));
      if (exec.ok) {
        setLastResult(JSON.stringify(exec.result, null, 2));
        setNotice(`Sandbox test succeeded in ${exec.durationMs}ms.`);
      } else {
        setError(exec.error ?? "Sandbox execution failed.");
      }
      await pluginRuntime.deactivatePlugin(manifest.id);
    } catch (err: unknown) {
      setLogs(pluginRuntime.getLogs(pluginId.trim()));
      setError(err instanceof Error ? err.message : "Sandbox test failed.");
    } finally {
      testAbortRef.current = null;
      setTesting(false);
    }
  };

  const handleCancelTest = () => {
    testAbortRef.current?.abort("Cancelled from Developer Studio");
  };

  const handlePublishToLocalCatalog = async () => {
    if (!builtPackage) return;
    setError(null);
    try {
      await localCatalogProvider.registerLocalPackage(builtPackage);
      setNotice(
        `Published ${builtPackage.manifest.id}@${builtPackage.manifest.version} to the Local Development Catalog.`
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to publish locally.");
    }
  };

  const handleExportPackage = () => {
    if (!builtPackage) return;
    const blob = new Blob([JSON.stringify(builtPackage, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${builtPackage.manifest.id}-${builtPackage.manifest.version}.nova-plugin`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleScaffoldIntoProject = async () => {
    if (!activeProject) {
      setError("Open a project first to scaffold plugin files into the workspace.");
      return;
    }
    setError(null);
    try {
      const manifest = validatePluginManifest(buildManifestObject());
      const base = `plugins/${manifest.id}`;
      await createFile(
        activeProject.id,
        `${base}/nova-plugin.json`,
        JSON.stringify(manifest, null, 2)
      );
      await createFile(activeProject.id, `${base}/index.js`, entryCode);
      setNotice(`Scaffolded plugin files into ${activeProject.name}/${base}/.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to scaffold files.");
    }
  };

  return (
    <div className="space-y-4">
      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
      {notice && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-200">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
          {notice}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        {/* Left: Manifest + Capabilities */}
        <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <h3 className="text-sm font-semibold text-white">
            1. Plugin Manifest & Capabilities
          </h3>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <label className="text-xs text-slate-300">
              Plugin ID
              <input
                type="text"
                value={pluginId}
                onChange={(e) => setPluginId(e.target.value)}
                className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100"
              />
            </label>
            <label className="text-xs text-slate-300">
              Name
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
              />
            </label>
            <label className="text-xs text-slate-300">
              Version
              <input
                type="text"
                value={version}
                onChange={(e) => setVersion(e.target.value)}
                className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100"
              />
            </label>
            <label className="text-xs text-slate-300">
              Author
              <input
                type="text"
                value={author}
                onChange={(e) => setAuthor(e.target.value)}
                className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
              />
            </label>
          </div>
          <label className="block text-xs text-slate-300">
            Description
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
            />
          </label>

          <div>
            <p className="mb-1.5 text-xs font-medium text-slate-300">
              SDK Capabilities ({selectedCaps.length} selected)
            </p>
            <div className="grid max-h-44 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2">
              {capabilities.map((cap) => (
                <label
                  key={cap.id}
                  className="flex items-start gap-2 rounded-md border border-slate-800 bg-slate-950/60 p-2 text-[11px] text-slate-200"
                >
                  <input
                    type="checkbox"
                    checked={selectedCaps.includes(cap.id)}
                    onChange={() => toggleCap(cap.id)}
                    className="mt-0.5 rounded border-slate-600"
                  />
                  <span>
                    <span className="font-mono text-indigo-300">{cap.id}</span>
                    <span className="block text-[10px] text-slate-400">
                      {cap.category} · {cap.risk} risk
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </div>
        </div>

        {/* Right: Sandboxed Entry Code + Actions */}
        <div className="flex flex-col space-y-3 rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <h3 className="text-sm font-semibold text-white">
            2. Sandboxed Entry Code (index.js)
          </h3>
          <textarea
            aria-label="Plugin Entry Code"
            value={entryCode}
            onChange={(e) => setEntryCode(e.target.value)}
            rows={11}
            className="w-full flex-1 rounded-md border border-slate-700 bg-slate-950 p-2.5 font-mono text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
          />

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void handleTestInRuntime()}
              className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
            >
              <Play className="h-3.5 w-3.5" />
              Test in Isolated Runtime
            </button>
            <button
              type="button"
              onClick={handleCancelTest}
              disabled={!testing}
              className="inline-flex items-center gap-1.5 rounded-md border border-rose-500/40 bg-rose-950/30 px-3 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-900/40 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Cancel Test
            </button>
            <button
              type="button"
              onClick={() => void handleValidateAndPackage()}
              className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
            >
              <Package className="h-3.5 w-3.5" />
              Validate & Package
            </button>
            <button
              type="button"
              onClick={() => void handleScaffoldIntoProject()}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
            >
              <FolderPlus className="h-3.5 w-3.5" />
              Scaffold in Project
            </button>
            {builtPackage && (
              <>
                <button
                  type="button"
                  onClick={handleExportPackage}
                  className="inline-flex items-center gap-1.5 rounded-md border border-indigo-500/40 bg-indigo-950/40 px-3 py-1.5 text-xs font-medium text-indigo-200 hover:bg-indigo-900/50"
                >
                  <Download className="h-3.5 w-3.5" />
                  Export .nova-plugin
                </button>
                <button
                  type="button"
                  onClick={() => void handlePublishToLocalCatalog()}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
                >
                  Publish to Local Catalog
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Execution output & redacted logs */}
      {(lastResult || logs.length > 0) && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-white">
            <Terminal className="h-3.5 w-3.5 text-indigo-400" />
            Isolated Runtime Execution Logs (Sensitive Data Redacted)
          </div>
          {lastResult && (
            <pre className="mb-2 overflow-x-auto rounded-md border border-slate-800 bg-slate-950 p-2 font-mono text-[11px] text-emerald-300">
              {lastResult}
            </pre>
          )}
          <div className="space-y-1 font-mono text-[11px]">
            {logs.map((log) => (
              <div
                key={log.id}
                className="rounded border border-slate-800/80 bg-slate-950/60 px-2.5 py-1 text-slate-300"
              >
                <span className="text-indigo-400">[{log.level}]</span> {log.message}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
