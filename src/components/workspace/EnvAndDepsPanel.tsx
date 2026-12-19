import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  Package,
  ShieldCheck,
  Sliders,
  XCircle,
} from "lucide-react";
import { buildDependencyInstallPlan } from "../../core/fullstack/dependencyManager";
import {
  maskSecretValue,
  validateProjectEnv,
} from "../../core/fullstack/envConfig";
import type {
  DependencyInstallPlan,
  DependencyInstallResult,
  RuntimeFileInput,
} from "../../core/runtime/contracts";
import type { RuntimeClient } from "../../core/runtime/runtimeClient";

interface EnvAndDepsPanelProps {
  projectId: string;
  files: RuntimeFileInput[];
  envVars: Record<string, string>;
  gatewayReachable: boolean;
  runtimeClient: RuntimeClient;
  onEnvVarsChange: (next: Record<string, string>) => void;
}

export function EnvAndDepsPanel({
  projectId,
  files,
  envVars,
  gatewayReachable,
  runtimeClient,
  onEnvVarsChange,
}: EnvAndDepsPanelProps) {
  const [subTab, setSubTab] = useState<"env" | "deps">("env");
  const [revealedKeys, setRevealedKeys] = useState<Record<string, boolean>>({});
  const [depPlan, setDepPlan] = useState<DependencyInstallPlan | null>(null);
  const [installResult, setInstallResult] = useState<DependencyInstallResult | null>(null);
  const [isInstalling, setIsInstalling] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const envReport = useMemo(
    () => validateProjectEnv(files, envVars),
    [files, envVars]
  );

  const loadDepPlan = useCallback(async () => {
    if (!gatewayReachable) {
      setDepPlan(buildDependencyInstallPlan(projectId, files));
      return;
    }
    try {
      const plan = await runtimeClient.planDependencies(projectId, files);
      setDepPlan(plan);
    } catch {
      setDepPlan(buildDependencyInstallPlan(projectId, files));
    }
  }, [files, gatewayReachable, projectId, runtimeClient]);

  useEffect(() => {
    void loadDepPlan();
  }, [loadDepPlan]);

  const handleApproveInstall = async () => {
    if (!gatewayReachable || isInstalling) return;
    setIsInstalling(true);
    setInstallResult(null);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const result = await runtimeClient.installDependencies(projectId, files, {
        approved: true,
        signal: controller.signal,
      });
      setInstallResult(result);
      await loadDepPlan();
    } catch (err) {
      setInstallResult({
        state: "failed",
        packageManager: "npm",
        installedPackages: [],
        lockfileUpdated: false,
        lifecycleScriptsIgnored: true,
        output: "",
        error: err instanceof Error ? err.message : "Installation failed.",
        durationMs: 0,
      });
    } finally {
      abortRef.current = null;
      setIsInstalling(false);
    }
  };

  const handleCancelInstall = () => {
    abortRef.current?.abort();
  };

  const pendingPackages = depPlan?.packages.filter((p) => !p.alreadyInstalled) ?? [];

  return (
    <div className="flex h-full flex-col bg-slate-950 text-slate-200">
      <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900/70 px-3 py-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setSubTab("env")}
            className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium ${
              subTab === "env"
                ? "bg-indigo-600 text-white"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Sliders className="h-3.5 w-3.5" />
            Environment ({envReport.variables.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab("deps")}
            className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium ${
              subTab === "deps"
                ? "bg-indigo-600 text-white"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Package className="h-3.5 w-3.5" />
            Dependencies ({pendingPackages.length} pending)
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        {subTab === "env" ? (
          <>
            <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-2.5 text-xs text-slate-400">
              <div className="flex items-center gap-1.5 font-semibold text-slate-200">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                Project-Scoped Local Environment
              </div>
              <p className="mt-1 text-[11px]">
                Backend-private variables are injected only into this project&apos;s isolated backend process. NOVA&apos;s AI provider API keys are never passed to generated apps, and secret <code className="font-mono">.env</code> files are excluded from exports.
              </p>
            </div>

            {envReport.warnings.length > 0 && (
              <div className="rounded-lg border border-amber-500/40 bg-amber-950/30 p-2.5 text-xs text-amber-200">
                {envReport.warnings.map((w, idx) => (
                  <div key={idx}>{w}</div>
                ))}
              </div>
            )}

            {envReport.variables.length === 0 ? (
              <p className="rounded-lg border border-dashed border-slate-800 p-3 text-xs text-slate-400">
                No <code className="font-mono">.env.example</code> template found in this project.
              </p>
            ) : (
              <div className="space-y-2">
                {envReport.variables.map((v) => {
                  const val = envVars[v.key] ?? "";
                  const revealed = Boolean(revealedKeys[v.key]);
                  return (
                    <div
                      key={v.key}
                      className="rounded-lg border border-slate-800 bg-slate-900/50 p-2.5"
                    >
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-semibold text-white">
                          {v.key}
                        </span>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                            v.scope === "frontend-public"
                              ? "bg-sky-500/15 text-sky-300"
                              : "bg-purple-500/15 text-purple-300"
                          }`}
                        >
                          {v.scope === "frontend-public" ? "Frontend Public" : "Backend Private"}
                        </span>
                      </div>
                      {v.description && (
                        <p className="mb-1.5 text-[11px] text-slate-400">
                          {v.description}
                        </p>
                      )}
                      <div className="flex items-center gap-1.5">
                        <input
                          aria-label={`Environment variable ${v.key}`}
                          type={v.isSecret && !revealed ? "password" : "text"}
                          value={val}
                          placeholder={
                            v.isSecret && v.defaultValue
                              ? maskSecretValue(v.defaultValue)
                              : v.defaultValue || "Enter local runtime value"
                          }
                          onChange={(e) =>
                            onEnvVarsChange({ ...envVars, [v.key]: e.target.value })
                          }
                          className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-200"
                        />
                        {v.isSecret && (
                          <button
                            type="button"
                            onClick={() =>
                              setRevealedKeys((prev) => ({
                                ...prev,
                                [v.key]: !prev[v.key],
                              }))
                            }
                            className="rounded border border-slate-700 bg-slate-900 p-1 text-slate-400 hover:text-white"
                            title={revealed ? "Hide value" : "Reveal value"}
                          >
                            {revealed ? (
                              <EyeOff className="h-3.5 w-3.5" />
                            ) : (
                              <Eye className="h-3.5 w-3.5" />
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        ) : (
          <>
            <div className="rounded-lg border border-amber-500/30 bg-amber-950/20 p-2.5 text-[11px] text-amber-200">
              <div className="flex items-center gap-1.5 font-semibold">
                <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
                Explicit Approval Required (--ignore-scripts enforced)
              </div>
              <p className="mt-1 text-amber-200/80">
                NOVA never silently runs <code className="font-mono">npm install</code>. Lifecycle scripts are blocked by default, but importing third-party packages still runs external code — review every package before approving.
              </p>
            </div>

            {depPlan && depPlan.packages.length > 0 ? (
              <ul className="space-y-1.5">
                {depPlan.packages.map((pkg) => (
                  <li
                    key={`${pkg.section}:${pkg.name}`}
                    className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/50 px-2.5 py-2"
                  >
                    <div className="min-w-0">
                      <div className="font-mono text-xs font-semibold text-white">
                        {pkg.name}@{pkg.version}
                      </div>
                      <div className="text-[11px] text-slate-400">{pkg.reason}</div>
                    </div>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                        pkg.alreadyInstalled
                          ? "bg-emerald-500/15 text-emerald-300"
                          : "bg-amber-500/15 text-amber-300"
                      }`}
                    >
                      {pkg.alreadyInstalled ? "Available" : "Needs Install"}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="rounded-lg border border-dashed border-slate-800 p-3 text-xs text-slate-400">
                No external npm dependencies declared in <code className="font-mono">package.json</code>.
              </p>
            )}

            {pendingPackages.length > 0 && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!gatewayReachable || isInstalling}
                  onClick={() => void handleApproveInstall()}
                  className="inline-flex items-center gap-1.5 rounded bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {isInstalling
                    ? "Installing with --ignore-scripts..."
                    : `Approve & Install (${pendingPackages.length})`}
                </button>
                {isInstalling && (
                  <button
                    type="button"
                    onClick={handleCancelInstall}
                    className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-950/40 px-2.5 py-1.5 text-xs text-rose-200 hover:bg-rose-900/50"
                  >
                    <XCircle className="h-3.5 w-3.5" />
                    Cancel
                  </button>
                )}
              </div>
            )}

            {installResult && (
              <div
                className={`rounded-lg border p-2.5 text-xs ${
                  installResult.state === "succeeded"
                    ? "border-emerald-500/40 bg-emerald-950/30 text-emerald-200"
                    : "border-rose-500/40 bg-rose-950/40 text-rose-200"
                }`}
              >
                <div className="font-semibold">
                  Install {installResult.state} ({installResult.durationMs}ms)
                  {installResult.lockfileUpdated ? " · lockfile updated" : ""}
                </div>
                {installResult.error && <p className="mt-1">{installResult.error}</p>}
                {installResult.output && (
                  <pre className="mt-1.5 max-h-36 overflow-auto font-mono text-[10px] text-slate-300">
                    {installResult.output}
                  </pre>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
