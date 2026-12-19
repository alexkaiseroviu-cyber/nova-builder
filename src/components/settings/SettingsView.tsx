import { useEffect, useState, type FormEvent } from "react";
import { CheckCircle2, Cpu, Database, Rocket, RotateCcw, Save } from "lucide-react";
import { useApp } from "../../state/appServices";
import { ErrorBanner } from "../common/ErrorBanner";

export function SettingsView() {
  const {
    settings,
    backendInfo,
    aiRegistry,
    deploymentRegistry,
    saveSettings,
    resetSettings,
    error,
    clearError,
  } = useApp();

  const aiReports = aiRegistry.discoverCapabilities();
  const deployReports = deploymentRegistry.discoverCapabilities();

  const [providerId, setProviderId] = useState(settings.defaultAIProviderId);
  const [model, setModel] = useState(settings.defaultAIModel);
  const [localEndpoint, setLocalEndpoint] = useState(settings.localInferenceEndpoint);
  const [connectorId, setConnectorId] = useState(settings.defaultDeploymentConnectorId);
  const [fontSize, setFontSize] = useState(settings.editorFontSize);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    setProviderId(settings.defaultAIProviderId);
    setModel(settings.defaultAIModel);
    setLocalEndpoint(settings.localInferenceEndpoint);
    setConnectorId(settings.defaultDeploymentConnectorId);
    setFontSize(settings.editorFontSize);
  }, [settings]);

  const selectedProvider = aiReports.find((p) => p.id === providerId);

  const handleProviderChange = (nextProviderId: string) => {
    setProviderId(nextProviderId);
    const match = aiReports.find((p) => p.id === nextProviderId);
    if (match && match.defaultModels[0]) {
      setModel(match.defaultModels[0]);
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setSavedNotice(false);
    try {
      await saveSettings({
        defaultAIProviderId: providerId,
        defaultAIModel: model.trim() || "gpt-4.1",
        localInferenceEndpoint: localEndpoint.trim() || "http://localhost:11434",
        defaultDeploymentConnectorId: connectorId,
        editorFontSize: fontSize,
      });
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 3000);
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    setSaving(true);
    try {
      await resetSettings();
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 3000);
    } finally {
      setSaving(false);
    }
  };

  return (
    <main className="mx-auto w-full max-w-5xl space-y-8 px-4 py-8 sm:px-6">
      <div className="border-b border-slate-800 pb-5">
        <h1 className="text-2xl font-bold tracking-tight text-white">
          Platform Settings
        </h1>
        <p className="mt-1 text-sm text-slate-400">
          Configure local preferences, inspect storage persistence, and review
          registered AI provider and deployment contracts.
        </p>
      </div>

      {error && <ErrorBanner message={error} onDismiss={clearError} />}

      {/* Preferences Form */}
      <form
        onSubmit={handleSubmit}
        className="space-y-6 rounded-xl border border-slate-800 bg-slate-900/60 p-6"
      >
        <div className="grid gap-5 sm:grid-cols-2">
          <div>
            <label
              htmlFor="default-ai-provider"
              className="block text-xs font-medium tracking-wide text-slate-300 uppercase"
            >
              Default AI Provider
            </label>
            <select
              id="default-ai-provider"
              value={providerId}
              onChange={(e) => handleProviderChange(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
            >
              {aiReports.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.status.plannedPhase})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="default-ai-model"
              className="block text-xs font-medium tracking-wide text-slate-300 uppercase"
            >
              Preferred Model Identifier
            </label>
            <input
              id="default-ai-model"
              type="text"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              list="provider-default-models"
              className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
            />
            <datalist id="provider-default-models">
              {(selectedProvider?.defaultModels ?? []).map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </div>

          <div>
            <label
              htmlFor="local-inference-endpoint"
              className="block text-xs font-medium tracking-wide text-slate-300 uppercase"
            >
              Local Inference Endpoint (Ollama / Compatible)
            </label>
            <input
              id="local-inference-endpoint"
              type="url"
              value={localEndpoint}
              onChange={(e) => setLocalEndpoint(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="default-deployment-connector"
              className="block text-xs font-medium tracking-wide text-slate-300 uppercase"
            >
              Default Deployment Target
            </label>
            <select
              id="default-deployment-connector"
              value={connectorId}
              onChange={(e) => setConnectorId(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
            >
              {deployReports.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="editor-font-size"
              className="block text-xs font-medium tracking-wide text-slate-300 uppercase"
            >
              Editor Font Size ({fontSize}px)
            </label>
            <input
              id="editor-font-size"
              type="range"
              min={11}
              max={20}
              value={fontSize}
              onChange={(e) => setFontSize(Number(e.target.value))}
              className="mt-2.5 w-full accent-indigo-500"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-4">
          <div className="text-xs text-slate-400">
            {savedNotice && (
              <span className="inline-flex items-center gap-1.5 text-emerald-400">
                <CheckCircle2 className="h-4 w-4" />
                Settings saved to {backendInfo.label}.
              </span>
            )}
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleReset()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-sm font-medium text-slate-200 transition hover:bg-slate-700"
            >
              <RotateCcw className="h-4 w-4" />
              Reset Defaults
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-indigo-500 disabled:opacity-50"
            >
              <Save className="h-4 w-4" />
              {saving ? "Saving..." : "Save Settings"}
            </button>
          </div>
        </div>
      </form>

      {/* Storage Diagnostics */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-6">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <Database className="h-4 w-4 text-emerald-400" />
          Storage Backend
        </div>
        <p className="mt-2 text-sm text-slate-200">{backendInfo.label}</p>
        <p className="mt-1 text-xs text-slate-400">{backendInfo.details}</p>
      </section>

      {/* AI Provider Registry Table */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-6">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <Cpu className="h-4 w-4 text-indigo-400" />
          Registered AI Provider Contracts ({aiReports.length})
        </div>
        <div className="mt-4 space-y-3">
          {aiReports.map((provider) => (
            <div
              key={provider.id}
              className="rounded-lg border border-slate-800 bg-slate-950/60 p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-white">
                  {provider.name}
                </h3>
                <span className="rounded bg-slate-800 px-2 py-0.5 text-xs text-indigo-300">
                  {provider.status.summary}
                </span>
              </div>
              <p className="mt-1.5 text-xs text-slate-400">
                {provider.capabilities.notes}
              </p>
              <div className="mt-2.5 flex flex-wrap gap-2 text-[11px] text-slate-300">
                <span className="rounded bg-slate-800/80 px-2 py-0.5">
                  Streaming: {provider.capabilities.streaming ? "Yes" : "No"}
                </span>
                <span className="rounded bg-slate-800/80 px-2 py-0.5">
                  Tool Calling: {provider.capabilities.toolCalling ? "Yes" : "No"}
                </span>
                <span className="rounded bg-slate-800/80 px-2 py-0.5">
                  Execution:{" "}
                  {provider.capabilities.localExecution ? "Local Hardware" : "Remote API"}
                </span>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Deployment Connector Registry Table */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-6">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <Rocket className="h-4 w-4 text-cyan-400" />
          Registered Deployment Connectors ({deployReports.length})
        </div>
        <div className="mt-4 space-y-3">
          {deployReports.map((connector) => (
            <div
              key={connector.id}
              className="rounded-lg border border-slate-800 bg-slate-950/60 p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-white">
                  {connector.name}
                </h3>
                <span
                  className={`rounded px-2 py-0.5 text-xs ${
                    connector.status.availability === "ready"
                      ? "bg-emerald-500/15 text-emerald-300"
                      : "bg-slate-800 text-slate-300"
                  }`}
                >
                  {connector.status.summary}
                </span>
              </div>
              <p className="mt-1.5 text-xs text-slate-400">
                {connector.capabilities.notes}
              </p>
            </div>
          ))}
        </div>
      </section>
    </main>
  );
}
