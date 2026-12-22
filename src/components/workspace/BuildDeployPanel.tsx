import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  CloudUpload,
  FileArchive,
  Hammer,
  Loader2,
  RefreshCw,
  Rocket,
  ShieldAlert,
  Sparkles,
  Square,
  XCircle,
} from "lucide-react";
import { BuildAndExportClient } from "../../core/build/buildClient";
import type {
  ProductionBuildRecord,
  ProductionBuildTarget,
} from "../../core/build/contracts";
import type {
  DeploymentEnvironment,
  DeploymentProviderSummary,
  DeploymentRecord,
  EnvironmentConfig,
} from "../../core/deployment/contracts";
import { DeploymentGatewayClient } from "../../core/deployment/deploymentClient";
import type { ExportReport } from "../../core/export/contracts";
import type {
  RuntimeCompatibilityReport,
  RuntimeFileInput,
} from "../../core/runtime/contracts";

interface BuildDeployPanelProps {
  mode: "build" | "deploy";
  projectId: string;
  projectName: string;
  files: RuntimeFileInput[];
  compatibility: RuntimeCompatibilityReport;
  gatewayReachable: boolean;
  onRequestAiPrompt: (prompt: string) => void;
}

function triggerBase64ZipDownload(base64: string, fileName: string): void {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: "application/zip" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  // Attach to the document and defer revocation so browsers that start the
  // download asynchronously do not cancel it.
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_URL_REVOKE_DELAY_MS);
}

const DOWNLOAD_URL_REVOKE_DELAY_MS = 1_000;

export function BuildDeployPanel({
  mode,
  projectId,
  projectName,
  files,
  compatibility,
  gatewayReachable,
  onRequestAiPrompt,
}: BuildDeployPanelProps) {
  const buildClient = useMemo(() => new BuildAndExportClient(), []);
  const deployClient = useMemo(() => new DeploymentGatewayClient(), []);

  const supportedTargets = useMemo<ProductionBuildTarget[]>(() => {
    if (compatibility.adapterId === "fullstack-react-node") {
      return ["fullstack", "frontend", "backend"];
    }
    if (compatibility.adapterId === "node-api") {
      return ["backend"];
    }
    if (
      compatibility.adapterId === "vite-react" ||
      compatibility.adapterId === "static-web"
    ) {
      return ["frontend"];
    }
    return ["frontend"];
  }, [compatibility.adapterId]);

  const [buildTarget, setBuildTarget] = useState<ProductionBuildTarget>(
    supportedTargets[0] ?? "frontend"
  );
  const [minify, setMinify] = useState(true);
  const [sourcemap, setSourcemap] = useState(true);
  const [nodeEnv, setNodeEnv] = useState<"production" | "staging">("production");
  const [isBuilding, setIsBuilding] = useState(false);
  const [latestBuild, setLatestBuild] = useState<ProductionBuildRecord | null>(null);
  const [buildHistory, setBuildHistory] = useState<ProductionBuildRecord[]>([]);
  const [buildError, setBuildError] = useState<string | null>(null);

  const [includeDocker, setIncludeDocker] = useState(true);
  const [includeCi, setIncludeCi] = useState(true);
  const [exportDbEngine, setExportDbEngine] = useState<"sqlite" | "postgresql">("sqlite");
  const [isExporting, setIsExporting] = useState(false);
  const [exportReport, setExportReport] = useState<ExportReport | null>(null);

  const [providers, setProviders] = useState<DeploymentProviderSummary[]>([]);
  const [selectedProviderId, setSelectedProviderId] = useState("docker-compose");
  const [targetName, setTargetName] = useState(
    projectName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "nova-app"
  );
  const [deployEnv, setDeployEnv] = useState<DeploymentEnvironment>("production");
  const [environments, setEnvironments] = useState<EnvironmentConfig[]>([]);
  const [newSecretKey, setNewSecretKey] = useState("");
  const [newSecretRef, setNewSecretRef] = useState("");
  const [healthBusyId, setHealthBusyId] = useState<string | null>(null);
  const [deployDbEngine, setDeployDbEngine] = useState<"postgresql" | "sqlite">("postgresql");
  const [deployHistory, setDeployHistory] = useState<DeploymentRecord[]>([]);
  const [activeDeployment, setActiveDeployment] = useState<DeploymentRecord | null>(null);
  const [isDeploying, setIsDeploying] = useState(false);
  const [deployError, setDeployError] = useState<string | null>(null);
  const [confirmLiveDeploy, setConfirmLiveDeploy] = useState(false);

  useEffect(() => {
    setBuildTarget(supportedTargets[0] ?? "frontend");
  }, [supportedTargets]);

  const loadHistoryAndProviders = useCallback(async () => {
    if (!gatewayReachable) return;
    try {
      const [bh, provRes, dh, envRes] = await Promise.all([
        buildClient.getBuildHistory(projectId),
        deployClient.listProviders(),
        deployClient.getDeploymentHistory(projectId),
        deployClient.getEnvironments(projectId).catch(() => ({ environments: [] })),
      ]);
      setBuildHistory(bh.history);
      if (bh.activeBuild) setLatestBuild(bh.activeBuild);
      else if (bh.history[0]) setLatestBuild(bh.history[0]);
      setProviders(provRes.providers);
      setDeployHistory(dh.deployments);
      if (dh.deployments[0]) setActiveDeployment(dh.deployments[0]);
      setEnvironments(envRes.environments);
    } catch {
      // Gateway offline or transient error handled gracefully
    }
  }, [buildClient, deployClient, gatewayReachable, projectId]);

  useEffect(() => {
    void loadHistoryAndProviders();
  }, [loadHistoryAndProviders]);

  const handleStartBuild = async () => {
    if (!gatewayReachable || isBuilding) return;
    setIsBuilding(true);
    setBuildError(null);
    try {
      const record = await buildClient.startBuild({
        projectId,
        projectName,
        files,
        config: {
          target: buildTarget,
          minify,
          sourcemap,
          nodeEnv,
        },
      });
      setLatestBuild(record);
      const bh = await buildClient.getBuildHistory(projectId);
      setBuildHistory(bh.history);
    } catch (err) {
      setBuildError(err instanceof Error ? err.message : "Production build failed.");
    } finally {
      setIsBuilding(false);
    }
  };

  const handleCancelBuild = async () => {
    if (!gatewayReachable) return;
    try {
      const cancelled = await buildClient.cancelBuild(projectId);
      if (cancelled) setLatestBuild(cancelled);
    } catch (err) {
      setBuildError(err instanceof Error ? err.message : "Cancel failed.");
    }
  };

  const handleExportZip = async () => {
    if (!gatewayReachable || isExporting) return;
    setIsExporting(true);
    setBuildError(null);
    try {
      const res = await buildClient.exportProjectZip({
        projectId,
        projectName,
        files,
        options: {
          includeDocker,
          includeCiWorkflow: includeCi,
          databaseEngine: exportDbEngine,
        },
      });
      setExportReport(res.report);
      triggerBase64ZipDownload(res.archiveBase64, res.report.archiveFileName);
    } catch (err) {
      setBuildError(err instanceof Error ? err.message : "Portable ZIP export failed.");
    } finally {
      setIsExporting(false);
    }
  };

  const selectedProvider = providers.find((p) => p.id === selectedProviderId);

  const handleRunDeploy = async (execMode: "prepare" | "deploy") => {
    if (!gatewayReachable || isDeploying) return;
    if (execMode === "deploy" && !confirmLiveDeploy) {
      setDeployError("Confirm live deployment before executing against a remote provider.");
      return;
    }
    setIsDeploying(true);
    setDeployError(null);
    try {
      const record = await deployClient.executeDeployment({
        providerId: selectedProviderId,
        projectId,
        projectName,
        files,
        mode: execMode,
        confirmed: execMode === "deploy" ? confirmLiveDeploy : false,
        config: {
          connectorId: selectedProviderId,
          targetName: targetName.trim(),
          environment: deployEnv,
          databaseEngine: deployDbEngine,
          secretRefs: activeEnvConfig?.secretRefs,
          healthCheckPath: activeEnvConfig?.healthCheckPath,
        },
      });
      setActiveDeployment(record);
      setConfirmLiveDeploy(false);
      const dh = await deployClient.getDeploymentHistory(projectId);
      setDeployHistory(dh.deployments);
    } catch (err) {
      setDeployError(err instanceof Error ? err.message : "Deployment action failed.");
    } finally {
      setIsDeploying(false);
    }
  };

  const activeEnvConfig = environments.find((e) => e.environment === deployEnv);

  const handleAddSecretRef = async () => {
    if (!gatewayReachable) return;
    const key = newSecretKey.trim().toUpperCase();
    const refName = newSecretRef.trim().toUpperCase();
    if (!key || !refName) return;
    setDeployError(null);
    try {
      const current = activeEnvConfig ?? {
        environment: deployEnv,
        targetName: targetName.trim() || projectId,
        healthCheckPath: "/",
        publicEnv: {},
        secretRefs: [],
      };
      const updated = await deployClient.saveEnvironment(projectId, {
        ...current,
        targetName: targetName.trim() || current.targetName,
        secretRefs: [
          ...current.secretRefs.filter((r) => r.key !== key),
          { key, refName, required: true },
        ],
      });
      setEnvironments((prev) => [
        ...prev.filter((e) => e.environment !== updated.environment),
        updated,
      ]);
      setNewSecretKey("");
      setNewSecretRef("");
    } catch (err) {
      setDeployError(err instanceof Error ? err.message : "Failed to save secret reference.");
    }
  };

  const handleHealthCheck = async (deploymentId: string) => {
    if (!gatewayReachable) return;
    setHealthBusyId(deploymentId);
    setDeployError(null);
    try {
      await deployClient.checkHealth(deploymentId, activeEnvConfig?.healthCheckPath);
      const dh = await deployClient.getDeploymentHistory(projectId);
      setDeployHistory(dh.deployments);
      const updated = dh.deployments.find((d) => d.deploymentId === deploymentId);
      if (updated) setActiveDeployment(updated);
    } catch (err) {
      setDeployError(err instanceof Error ? err.message : "Health check failed.");
    } finally {
      setHealthBusyId(null);
    }
  };

  const handlePromote = async (sourceDeploymentId: string) => {
    if (!gatewayReachable || isDeploying) return;
    setIsDeploying(true);
    setDeployError(null);
    try {
      const promoted = await deployClient.promoteDeployment({
        projectId,
        sourceDeploymentId,
        targetEnvironment: "production",
        confirmed: true,
      });
      setActiveDeployment(promoted);
      const dh = await deployClient.getDeploymentHistory(projectId);
      setDeployHistory(dh.deployments);
    } catch (err) {
      setDeployError(err instanceof Error ? err.message : "Promotion failed.");
    } finally {
      setIsDeploying(false);
    }
  };

  const handleRollback = async (targetDeploymentId: string) => {
    if (!gatewayReachable || isDeploying) return;
    setIsDeploying(true);
    setDeployError(null);
    try {
      const rolledBack = await deployClient.rollbackDeployment({
        projectId,
        targetDeploymentId,
        confirmed: true,
      });
      setActiveDeployment(rolledBack);
      const dh = await deployClient.getDeploymentHistory(projectId);
      setDeployHistory(dh.deployments);
    } catch (err) {
      setDeployError(err instanceof Error ? err.message : "Rollback failed.");
    } finally {
      setIsDeploying(false);
    }
  };

  const handleCancelDeploy = async (deploymentId: string) => {
    if (!gatewayReachable) return;
    setDeployError(null);
    try {
      const cancelled = await deployClient.cancelDeployment(deploymentId);
      setActiveDeployment(cancelled);
      const dh = await deployClient.getDeploymentHistory(projectId);
      setDeployHistory(dh.deployments);
    } catch (err) {
      setDeployError(err instanceof Error ? err.message : "Cancellation failed.");
    }
  };

  const handleRefreshDeployment = async (deploymentId: string) => {
    if (!gatewayReachable) return;
    try {
      const updated = await deployClient.refreshDeploymentStatus(deploymentId);
      setActiveDeployment(updated);
      const dh = await deployClient.getDeploymentHistory(projectId);
      setDeployHistory(dh.deployments);
    } catch (err) {
      setDeployError(err instanceof Error ? err.message : "Status refresh failed.");
    }
  };

  if (mode === "build") {
    return (
      <div
        data-testid="build-export-panel"
        className="flex h-full flex-col overflow-y-auto bg-slate-950 p-3 text-xs text-slate-200"
      >
        <div className="mb-3 flex items-center justify-between border-b border-slate-800 pb-2">
          <div className="flex items-center gap-1.5 font-semibold text-white">
            <Hammer className="h-3.5 w-3.5 text-indigo-400" />
            Production Build &amp; Portable Export
          </div>
          <button
            type="button"
            onClick={() =>
              onRequestAiPrompt(
                "Audit this project for production readiness: check missing build config, .env.example placeholders, exposed secrets, and deployment readiness."
              )
            }
            className="inline-flex items-center gap-1 rounded border border-indigo-500/40 bg-indigo-950/50 px-2 py-0.5 text-[11px] text-indigo-200 hover:bg-indigo-900/50"
          >
            <Sparkles className="h-3 w-3" />
            AI Readiness Audit
          </button>
        </div>

        {!gatewayReachable && (
          <div className="mb-3 rounded border border-amber-500/30 bg-amber-950/30 p-2 text-[11px] text-amber-200">
            Local gateway is offline. Run <code>npm run dev:all</code> to execute real production builds and ZIP exports.
          </div>
        )}

        {buildError && (
          <div className="mb-3 rounded border border-rose-500/40 bg-rose-950/40 p-2 text-[11px] text-rose-200">
            {buildError}
          </div>
        )}

        <section className="mb-4 rounded-lg border border-slate-800 bg-slate-900/60 p-3">
          <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
            1. Production Build Engine
          </h3>
          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-slate-400">Build Target</span>
              <select
                aria-label="Build target"
                value={buildTarget}
                onChange={(e) =>
                  setBuildTarget(e.target.value as ProductionBuildTarget)
                }
                className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
              >
                {supportedTargets.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-slate-400">Environment</span>
              <select
                aria-label="Build environment"
                value={nodeEnv}
                onChange={(e) =>
                  setNodeEnv(e.target.value as "production" | "staging")
                }
                className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
              >
                <option value="production">production</option>
                <option value="staging">staging</option>
              </select>
            </label>
          </div>
          <div className="mt-2 flex items-center gap-4 text-[11px] text-slate-300">
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={minify}
                onChange={(e) => setMinify(e.target.checked)}
              />
              Minify output
            </label>
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={sourcemap}
                onChange={(e) => setSourcemap(e.target.checked)}
              />
              Emit sourcemaps
            </label>
          </div>
          <div className="mt-3 flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleStartBuild()}
              disabled={!gatewayReachable || isBuilding || !compatibility.supported}
              className="inline-flex items-center gap-1.5 rounded bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              {isBuilding ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Hammer className="h-3.5 w-3.5" />
              )}
              {isBuilding ? "Building..." : "Run Production Build"}
            </button>
            {isBuilding && (
              <button
                type="button"
                onClick={() => void handleCancelBuild()}
                className="inline-flex items-center gap-1 rounded bg-rose-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-rose-500"
              >
                <Square className="h-3 w-3" />
                Cancel
              </button>
            )}
          </div>

          {latestBuild && (
            <div className="mt-3 rounded border border-slate-800 bg-slate-950 p-2.5">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 font-medium capitalize">
                  {latestBuild.state === "succeeded" ? (
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                  ) : latestBuild.state === "failed" ? (
                    <XCircle className="h-3.5 w-3.5 text-rose-400" />
                  ) : (
                    <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
                  )}
                  State: {latestBuild.state} ({latestBuild.target})
                </span>
                <span className="text-[11px] text-slate-400">
                  {latestBuild.durationMs}ms · exit {latestBuild.exitCode ?? "-"}
                </span>
              </div>
              {latestBuild.errorSummary && (
                <div className="mt-2 rounded bg-rose-950/50 p-2 text-[11px] text-rose-200">
                  <div>{latestBuild.errorSummary}</div>
                  <button
                    type="button"
                    onClick={() =>
                      onRequestAiPrompt(
                        `Fix this production build failure (${latestBuild.target}):\n${latestBuild.errorSummary}`
                      )
                    }
                    className="mt-1.5 inline-flex items-center gap-1 rounded bg-indigo-600 px-2 py-0.5 text-[11px] text-white hover:bg-indigo-500"
                  >
                    <Sparkles className="h-3 w-3" />
                    Fix Build Error with AI
                  </button>
                </div>
              )}
              {latestBuild.artifacts.length > 0 && (
                <div className="mt-2">
                  <div className="text-[11px] font-medium text-emerald-300">
                    Artifacts ({latestBuild.artifacts.length} files ·{" "}
                    {(latestBuild.totalArtifactBytes / 1024).toFixed(1)} KB)
                  </div>
                  <ul className="mt-1 max-h-28 space-y-0.5 overflow-y-auto font-mono text-[10px] text-slate-300">
                    {latestBuild.artifacts.map((a) => (
                      <li key={a.relativePath} className="flex justify-between">
                        <span>{a.relativePath}</span>
                        <span className="text-slate-500">
                          {(a.sizeBytes / 1024).toFixed(1)} KB
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {latestBuild.logs.length > 0 && (
                <div className="mt-2 max-h-24 overflow-y-auto rounded bg-slate-900 p-1.5 font-mono text-[10px] text-slate-300">
                  {latestBuild.logs.map((l) => (
                    <div key={l.id}>{l.message}</div>
                  ))}
                </div>
              )}
            </div>
          )}

          {buildHistory.length > 1 && (
            <div className="mt-2">
              <div className="text-[11px] font-medium text-slate-400">
                Build History ({buildHistory.length})
              </div>
              <ul className="mt-1 max-h-24 space-y-1 overflow-y-auto text-[11px]">
                {buildHistory.slice(0, 6).map((b) => (
                  <li
                    key={b.buildId}
                    className="flex items-center justify-between rounded bg-slate-950/70 px-2 py-1"
                  >
                    <span className="capitalize">
                      {b.target} · {b.state}
                    </span>
                    <span className="text-slate-500">{b.durationMs}ms</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>

        <section className="rounded-lg border border-slate-800 bg-slate-900/60 p-3">
          <h3 className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
            <Archive className="h-3.5 w-3.5 text-emerald-400" />
            2. Portable ZIP Export (Self-Contained)
          </h3>
          <div className="space-y-1.5 text-[11px] text-slate-300">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={includeDocker}
                onChange={(e) => setIncludeDocker(e.target.checked)}
              />
              Include Dockerfile &amp; docker-compose.yml
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={includeCi}
                onChange={(e) => setIncludeCi(e.target.checked)}
              />
              Include GitHub Actions CI starter
            </label>
            <label className="flex items-center gap-2">
              <span>Database template:</span>
              <select
                aria-label="Export database template"
                value={exportDbEngine}
                onChange={(e) =>
                  setExportDbEngine(e.target.value as "sqlite" | "postgresql")
                }
                className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 text-[11px]"
              >
                <option value="sqlite">SQLite (local default)</option>
                <option value="postgresql">PostgreSQL</option>
              </select>
            </label>
          </div>
          <p className="mt-2 text-[10px] text-slate-400">
            Strictly excludes <code>.env</code> secrets, <code>.nova-data/</code>,{" "}
            <code>node_modules/</code>, and private keys. Always includes{" "}
            <code>.env.example</code> and <code>nova-export-manifest.json</code>.
          </p>
          <button
            type="button"
            onClick={() => void handleExportZip()}
            disabled={!gatewayReachable || isExporting}
            className="mt-2.5 inline-flex items-center gap-1.5 rounded bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            {isExporting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <FileArchive className="h-3.5 w-3.5" />
            )}
            {isExporting ? "Packaging ZIP..." : "Export Portable ZIP"}
          </button>

          {exportReport && (
            <div className="mt-3 rounded border border-emerald-500/30 bg-slate-950 p-2 text-[11px]">
              <div className="font-medium text-emerald-300">
                Exported {exportReport.archiveFileName} (
                {(exportReport.archiveSizeBytes / 1024).toFixed(1)} KB) · Manifest{" "}
                {exportReport.manifestValid ? "Verified" : "Invalid"}
              </div>
              <div className="mt-1 text-slate-400">
                Included: {exportReport.includedFiles.length} files (
                {exportReport.generatedFiles.length} generated) · Excluded:{" "}
                {exportReport.excludedFiles.length}
              </div>
              {exportReport.warnings.length > 0 && (
                <ul className="mt-1 list-disc pl-4 text-amber-300">
                  {exportReport.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </section>
      </div>
    );
  }

  return (
    <div
      data-testid="deploy-panel"
      className="flex h-full flex-col overflow-y-auto bg-slate-950 p-3 text-xs text-slate-200"
    >
      <div className="mb-3 flex items-center justify-between border-b border-slate-800 pb-2">
        <div className="flex items-center gap-1.5 font-semibold text-white">
          <Rocket className="h-3.5 w-3.5 text-indigo-400" />
          Deployment Providers
        </div>
        <button
          type="button"
          onClick={() => void loadHistoryAndProviders()}
          className="inline-flex items-center gap-1 rounded border border-slate-700 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-800"
        >
          <RefreshCw className="h-3 w-3" />
          Refresh
        </button>
      </div>

      {!gatewayReachable && (
        <div className="mb-3 rounded border border-amber-500/30 bg-amber-950/30 p-2 text-[11px] text-amber-200">
          Start the local gateway (<code>npm run dev:all</code>) to check server-side provider auth and run deployments.
        </div>
      )}

      {deployError && (
        <div
          role="alert"
          aria-live="assertive"
          className="mb-3 rounded border border-rose-500/40 bg-rose-950/40 p-2 text-[11px] text-rose-200"
        >
          {deployError}
        </div>
      )}

      <section className="mb-3 rounded-lg border border-slate-800 bg-slate-900/60 p-3">
        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-slate-400">Provider</span>
          <select
            aria-label="Deployment provider"
            value={selectedProviderId}
            onChange={(e) => setSelectedProviderId(e.target.value)}
            className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
          >
            {providers.length > 0 ? (
              providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.authenticated ? "Authenticated" : p.availability})
                </option>
              ))
            ) : (
              <>
                <option value="docker-compose">Docker Compose / Self-Hosted</option>
                <option value="vercel">Vercel</option>
                <option value="render">Render</option>
                <option value="cloudflare">Cloudflare Pages / Workers</option>
              </>
            )}
          </select>
        </label>

        {selectedProvider && (
          <div className="mt-2 rounded bg-slate-950/80 p-2 text-[11px] text-slate-300">
            <div className="flex items-center justify-between">
              <span className="font-medium text-white">{selectedProvider.name}</span>
              <span
                className={
                  "rounded px-1.5 py-0.5 text-[10px] font-medium " +
                  (selectedProvider.authenticated
                    ? "bg-emerald-950 text-emerald-300"
                    : "bg-amber-950 text-amber-300")
                }
              >
                {selectedProvider.authenticated ? "Ready" : "Unconfigured"}
              </span>
            </div>
            <p className="mt-1 text-slate-400">{selectedProvider.summary}</p>
            <div className="mt-1.5 flex flex-wrap gap-1 text-[10px]">
              <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">
                API: {selectedProvider.capabilities.supportsDirectApiDeploy ? "Yes" : "Config Only"}
              </span>
              <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">
                Promotion: {selectedProvider.capabilities.supportsPromotion ? "Yes" : "Prepared"}
              </span>
              <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">
                Rollback: {selectedProvider.capabilities.supportsRollback ? "Yes" : "Prepared"}
              </span>
              <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">
                Cancel: {selectedProvider.capabilities.supportsCancellation ? "Yes" : "No"}
              </span>
            </div>
          </div>
        )}

        <div className="mt-2 grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-slate-400">Target / Service Name</span>
            <input
              aria-label="Deployment target name"
              value={targetName}
              onChange={(e) => setTargetName(e.target.value)}
              className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-slate-400">Environment</span>
            <select
              aria-label="Deployment environment"
              value={deployEnv}
              onChange={(e) =>
                setDeployEnv(e.target.value as DeploymentEnvironment)
              }
              className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
            >
              <option value="production">production</option>
              <option value="development">development</option>
              <option value="staging">staging</option>
            </select>
          </label>
        </div>

        <label className="mt-2 flex items-center gap-2 text-[11px] text-slate-300">
          <span>Database:</span>
          <select
            aria-label="Deployment database engine"
            value={deployDbEngine}
            onChange={(e) =>
              setDeployDbEngine(e.target.value as "postgresql" | "sqlite")
            }
            className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-[11px]"
          >
            <option value="postgresql">PostgreSQL</option>
            <option value="sqlite">SQLite</option>
          </select>
        </label>

        {selectedProvider?.capabilities.supportsDirectApiDeploy &&
          selectedProvider.authenticated && (
            <label className="mt-2 flex items-center gap-2 rounded border border-amber-500/30 bg-amber-950/20 p-1.5 text-[11px] text-amber-200">
              <input
                type="checkbox"
                checked={confirmLiveDeploy}
                onChange={(e) => setConfirmLiveDeploy(e.target.checked)}
              />
              <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
              Confirm live remote deployment to {selectedProvider.name}
            </label>
          )}

        <div className="mt-2.5 rounded border border-slate-800 bg-slate-950/70 p-2">
          <div className="text-[11px] font-medium text-slate-300">
            Secret References ({deployEnv}) — names only, values stay on gateway
          </div>
          {activeEnvConfig && activeEnvConfig.secretRefs.length > 0 && (
            <ul className="mt-1 space-y-1 text-[10px]">
              {activeEnvConfig.secretRefs.map((ref) => (
                <li key={ref.key} className="flex items-center justify-between text-slate-300">
                  <span className="font-mono">
                    {ref.key} ← ${ref.refName}
                  </span>
                  <span
                    className={
                      ref.configuredOnGateway
                        ? "text-emerald-400"
                        : "text-amber-300"
                    }
                  >
                    {ref.configuredOnGateway ? "Configured" : "Missing on gateway"}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-1.5 flex gap-1.5">
            <input
              aria-label="App secret key"
              placeholder="DATABASE_URL"
              value={newSecretKey}
              onChange={(e) => setNewSecretKey(e.target.value)}
              className="w-1/2 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-100"
            />
            <input
              aria-label="Gateway secret reference name"
              placeholder="PROD_DATABASE_URL"
              value={newSecretRef}
              onChange={(e) => setNewSecretRef(e.target.value)}
              className="w-1/2 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-100"
            />
            <button
              type="button"
              onClick={() => void handleAddSecretRef()}
              disabled={!gatewayReachable || !newSecretKey.trim() || !newSecretRef.trim()}
              className="rounded border border-slate-700 px-2 py-0.5 text-[10px] text-slate-200 hover:bg-slate-800 disabled:opacity-40"
            >
              Add Ref
            </button>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void handleRunDeploy("prepare")}
            disabled={!gatewayReachable || isDeploying}
            className="inline-flex items-center gap-1.5 rounded bg-slate-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-700 disabled:opacity-50"
          >
            Prepare Config / Manifest
          </button>
          {selectedProvider?.capabilities.supportsDirectApiDeploy && (
            <button
              type="button"
              onClick={() => void handleRunDeploy("deploy")}
              disabled={
                !gatewayReachable ||
                isDeploying ||
                !selectedProvider.authenticated ||
                !confirmLiveDeploy
              }
              title={
                !selectedProvider.authenticated
                  ? `Configure ${selectedProvider.credentialEnvVars.join(", ")} in gateway .env`
                  : "Execute live deployment"
              }
              className="inline-flex items-center gap-1.5 rounded bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              <CloudUpload className="h-3.5 w-3.5" />
              Deploy Live
            </button>
          )}
        </div>
      </section>

      {activeDeployment && (
        <section className="mb-3 rounded-lg border border-slate-800 bg-slate-900/60 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-white">
              {activeDeployment.version ? `${activeDeployment.version} · ` : ""}
              {activeDeployment.providerName} ({activeDeployment.environment}) ·{" "}
              <span className="text-indigo-300">{activeDeployment.state}</span>
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {activeDeployment.deploymentUrl && (
                <button
                  type="button"
                  disabled={healthBusyId === activeDeployment.deploymentId}
                  onClick={() => void handleHealthCheck(activeDeployment.deploymentId)}
                  className="rounded border border-slate-700 px-2 py-0.5 text-[10px] text-emerald-300 hover:bg-slate-800"
                >
                  {healthBusyId === activeDeployment.deploymentId ? "Checking..." : "Health Check"}
                </button>
              )}
              {activeDeployment.executedRemotely && (
                <button
                  type="button"
                  onClick={() =>
                    void handleRefreshDeployment(activeDeployment.deploymentId)
                  }
                  className="text-[11px] text-indigo-300 hover:underline"
                >
                  Poll Status
                </button>
              )}
              {activeDeployment.executedRemotely &&
                (activeDeployment.state === "queued" ||
                  activeDeployment.state === "building" ||
                  activeDeployment.state === "deploying") && (
                  <button
                    type="button"
                    onClick={() => void handleCancelDeploy(activeDeployment.deploymentId)}
                    className="rounded border border-rose-500/40 px-2 py-0.5 text-[10px] text-rose-300 hover:bg-rose-950/50"
                  >
                    Cancel
                  </button>
                )}
            </div>
          </div>
          {activeDeployment.manifest && (
            <div className="mt-1 font-mono text-[10px] text-slate-400">
              Manifest {activeDeployment.manifest.version} · SHA {activeDeployment.manifest.filesHash} · {activeDeployment.manifest.fileCount} files
            </div>
          )}
          {activeDeployment.healthCheck && (
            <div className="mt-1 rounded bg-slate-950 px-2 py-1 text-[10px] text-slate-300">
              Health: <strong>{activeDeployment.healthCheck.status}</strong> — {activeDeployment.healthCheck.message}
            </div>
          )}
          {activeDeployment.recoveryGuidance && activeDeployment.recoveryGuidance.length > 0 && (
            <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[10px] text-amber-300">
              {activeDeployment.recoveryGuidance.map((tip, i) => (
                <li key={i}>{tip}</li>
              ))}
            </ul>
          )}
          <p className="mt-1 text-[11px] text-slate-300">
            {activeDeployment.summary}
          </p>
          {activeDeployment.deploymentUrl && (
            <a
              href={activeDeployment.deploymentUrl}
              target="_blank"
              rel="noreferrer"
              className="mt-1 inline-block text-[11px] text-emerald-400 underline"
            >
              {activeDeployment.deploymentUrl}
            </a>
          )}
          {activeDeployment.generatedFiles.length > 0 && (
            <div className="mt-2 space-y-1.5">
              {activeDeployment.generatedFiles.map((f) => (
                <div key={f.path} className="rounded bg-slate-950 p-2">
                  <div className="text-[11px] font-medium text-indigo-300">
                    {f.path}
                  </div>
                  <pre className="mt-1 max-h-28 overflow-auto font-mono text-[10px] text-slate-300">
                    {f.content}
                  </pre>
                </div>
              ))}
            </div>
          )}
          {activeDeployment.instructions.length > 0 && (
            <ol className="mt-2 list-decimal space-y-0.5 pl-4 text-[11px] text-slate-400">
              {activeDeployment.instructions.map((step, idx) => (
                <li key={idx}>{step}</li>
              ))}
            </ol>
          )}
        </section>
      )}

      {deployHistory.length > 0 && (
        <section className="rounded-lg border border-slate-800 bg-slate-900/60 p-3">
          <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
            Deployment History ({deployHistory.length})
          </h3>
          <ul className="space-y-1 text-[11px]">
            {deployHistory.slice(0, 8).map((d) => (
              <li
                key={d.deploymentId}
                className="flex flex-wrap items-center justify-between gap-1.5 rounded bg-slate-950/70 px-2 py-1.5"
              >
                <span>
                  {d.version ? <strong className="mr-1 text-indigo-300">{d.version}</strong> : null}
                  {d.providerName} ({d.targetName} · {d.environment})
                </span>
                <div className="flex items-center gap-1.5">
                  <span className="text-slate-400">{d.state}</span>
                  {(d.state === "succeeded" || d.state === "prepared-only") &&
                    d.environment !== "production" && (
                      <button
                        type="button"
                        onClick={() => void handlePromote(d.deploymentId)}
                        disabled={isDeploying}
                        className="rounded border border-indigo-500/40 px-1.5 py-0.5 text-[10px] text-indigo-300 hover:bg-indigo-950/50"
                      >
                        Promote
                      </button>
                    )}
                  {(d.state === "succeeded" || d.state === "prepared-only") && (
                    <button
                      type="button"
                      onClick={() => void handleRollback(d.deploymentId)}
                      disabled={isDeploying}
                      className="rounded border border-amber-500/40 px-1.5 py-0.5 text-[10px] text-amber-300 hover:bg-amber-950/50"
                    >
                      Rollback
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
