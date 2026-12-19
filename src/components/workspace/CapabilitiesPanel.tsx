import { Cpu, Rocket, Settings2 } from "lucide-react";
import { useApp } from "../../state/appServices";

export function CapabilitiesPanel() {
  const { aiRegistry, deploymentRegistry, settings, setView } = useApp();

  const aiReports = aiRegistry.discoverCapabilities();
  const deployReports = deploymentRegistry.discoverCapabilities();

  return (
    <aside
      aria-label="AI provider and deployment status"
      className="flex flex-col border-t border-slate-800 bg-slate-900/50 xl:w-80 xl:shrink-0 xl:border-t-0 xl:border-l"
    >
      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-2.5">
        <span className="text-xs font-semibold tracking-wider text-slate-400 uppercase">
          AI &amp; Deployment Contracts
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
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
            <Cpu className="h-4 w-4 text-indigo-400" />
            AI Providers ({aiReports.length})
          </div>
          <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
            Phase 1 defines typed provider interfaces and discovery. Live model
            inference and prompt orchestration arrive in Phases 2–3.
          </p>
          <ul className="mt-2.5 space-y-2">
            {aiReports.map((provider) => {
              const isDefault = provider.id === settings.defaultAIProviderId;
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
                    {isDefault && (
                      <span className="rounded bg-indigo-500/20 px-1.5 py-0.5 text-[10px] font-medium text-indigo-300">
                        Default
                      </span>
                    )}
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
