import { Cpu, Rocket, Server, Settings2 } from "lucide-react";
import { useApp } from "../../state/appServices";

export function CapabilitiesPanel() {
  const {
    providerReports,
    gatewayHealth,
    deploymentRegistry,
    settings,
    setView,
  } = useApp();

  const deployReports = deploymentRegistry.discoverCapabilities();

  return (
    <aside
      aria-label="AI provider and deployment status"
      className="flex flex-col border-t border-slate-800 bg-slate-900/50 xl:w-80 xl:shrink-0 xl:border-t-0 xl:border-l"
    >
      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-2.5">
        <span className="text-xs font-semibold tracking-wider text-slate-400 uppercase">
          AI Engine &amp; Deployment
        </span>
        <button
          type="button"
          onClick={() => setView("settings")}
          className="inline-flex items-center gap-1 text-xs font-medium text-indigo-300 hover:text-indigo-200"
        >
          <Settings2 className="h-3.5 w-3.5" />
          Configure
        </button>
      </div>

      <div className="flex-1 space-y-5 overflow-y-auto p-4">
        <div
          className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
            gatewayHealth.online
              ? "border-emerald-500/30 bg-emerald-950/30 text-emerald-200"
              : "border-amber-500/30 bg-amber-950/30 text-amber-200"
          }`}
        >
          <Server className="h-3.5 w-3.5 shrink-0" />
          <span>
            {gatewayHealth.online
              ? "Local AI Gateway Online"
              : "Gateway Offline (run npm run dev:gateway)"}
          </span>
        </div>

        <div>
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
            <Cpu className="h-4 w-4 text-indigo-400" />
            AI Providers ({providerReports.length})
          </div>
          <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
            Phase 2 live adapters run via the local Node gateway. Test
            connections or stream prompts in Settings.
          </p>
          <ul className="mt-2.5 space-y-2">
            {providerReports.map((provider) => {
              const isDefault = provider.id === settings.defaultAIProviderId;
              const isReady = provider.status.availability === "ready";
              return (
                <li
                  key={provider.id}
                  className={`rounded-lg border p-2.5 text-xs ${
                    isDefault
                      ? "border-indigo-500/40 bg-indigo-500/10"
                      : "border-slate-800 bg-slate-950/60"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-slate-100">
                      {provider.name}
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                        isReady
                          ? "bg-emerald-500/15 text-emerald-300"
                          : "bg-slate-800 text-amber-300"
                      }`}
                    >
                      {isDefault ? "Default" : provider.status.availability}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-400">
                    {provider.status.summary}
                  </p>
                </li>
              );
            })}
          </ul>
        </div>

        <div>
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
            <Rocket className="h-4 w-4 text-cyan-400" />
            Deployment Connectors ({deployReports.length})
          </div>
          <ul className="mt-2.5 space-y-2">
            {deployReports.map((connector) => {
              const isDefault =
                connector.id === settings.defaultDeploymentConnectorId;
              const isReady = connector.status.availability === "ready";
              return (
                <li
                  key={connector.id}
                  className={`rounded-lg border p-2.5 text-xs ${
                    isDefault
                      ? "border-cyan-500/40 bg-cyan-500/10"
                      : "border-slate-800 bg-slate-950/60"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-slate-100">
                      {connector.name}
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                        isReady
                          ? "bg-emerald-500/15 text-emerald-300"
                          : "bg-slate-800 text-slate-400"
                      }`}
                    >
                      {isReady ? "Ready" : connector.status.plannedPhase}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-400">
                    {connector.status.summary}
                  </p>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </aside>
  );
}
