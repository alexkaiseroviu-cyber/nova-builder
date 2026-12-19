import { useEffect, useState, type FormEvent } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Cpu,
  Database,
  KeyRound,
  Loader2,
  PlugZap,
  RefreshCw,
  Rocket,
  RotateCcw,
  Save,
  Server,
} from "lucide-react";
import type {
  AIConnectionTestResult,
  GenericHttpAuthMode,
  GenericHttpProviderConfig,
  GenericHttpRequestFormat,
  GenericHttpStreamFormat,
} from "../../core/ai/contracts";
import { useApp } from "../../state/appServices";
import { ErrorBanner } from "../common/ErrorBanner";
import { ProviderPlayground } from "./ProviderPlayground";

export function SettingsView() {
  const {
    settings,
    backendInfo,
    providerReports,
    deploymentRegistry,
    gatewayClient,
    gatewayHealth,
    refreshGatewayStatus,
    saveSettings,
    resetSettings,
    error,
    clearError,
  } = useApp();

  const deployReports = deploymentRegistry.discoverCapabilities();

  const [providerId, setProviderId] = useState(settings.defaultAIProviderId);
  const [model, setModel] = useState(settings.defaultAIModel);
  const [endpoints, setEndpoints] = useState<Record<string, string>>(
    settings.providerEndpoints
  );
  const [timeoutMs, setTimeoutMs] = useState(settings.requestTimeoutMs);
  const [genericHttp, setGenericHttp] = useState<GenericHttpProviderConfig>(
    settings.genericHttpConfig
  );
  const [connectorId, setConnectorId] = useState(
    settings.defaultDeploymentConnectorId
  );
  const [fontSize, setFontSize] = useState(settings.editorFontSize);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<AIConnectionTestResult | null>(
    null
  );

  useEffect(() => {
    setProviderId(settings.defaultAIProviderId);
    setModel(settings.defaultAIModel);
    setEndpoints(settings.providerEndpoints);
    setTimeoutMs(settings.requestTimeoutMs);
    setGenericHttp(settings.genericHttpConfig);
    setConnectorId(settings.defaultDeploymentConnectorId);
    setFontSize(settings.editorFontSize);
  }, [settings]);

  const selectedProvider = providerReports.find((p) => p.id === providerId);
  const currentEndpoint =
    providerId === "generic-http"
      ? genericHttp.baseUrl
      : (endpoints[providerId] ?? selectedProvider?.defaultBaseUrl ?? "");

  const availableModels = Array.from(
    new Set([
      ...(testResult?.providerId === providerId
        ? (testResult.discoveredModels ?? [])
        : []),
      ...(selectedProvider?.defaultModels ?? []),
    ])
  );

  const handleProviderChange = (nextProviderId: string) => {
    setProviderId(nextProviderId);
    setTestResult(null);
    const match = providerReports.find((p) => p.id === nextProviderId);
    if (match && match.defaultModels[0]) {
      setModel(match.defaultModels[0]);
    }
  };

  const handleEndpointChange = (value: string) => {
    if (providerId === "generic-http") {
      setGenericHttp((prev) => ({ ...prev, baseUrl: value }));
    } else {
      setEndpoints((prev) => ({ ...prev, [providerId]: value }));
    }
  };

  const handleTestConnection = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const result = await gatewayClient.testConnection({
        providerId,
        model: model.trim(),
        baseUrl: currentEndpoint.trim() || undefined,
        timeoutMs,
        genericHttp: providerId === "generic-http" ? genericHttp : undefined,
      });
      setTestResult(result);
    } finally {
      setTesting(false);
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
        providerEndpoints: endpoints,
        localInferenceEndpoint:
          endpoints.ollama?.trim() || "http://127.0.0.1:11434",
        requestTimeoutMs: timeoutMs,
        genericHttpConfig: genericHttp,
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
      setTestResult(null);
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
          Platform Settings &amp; AI Provider Engine
        </h1>
        <p className="mt-1 text-sm text-slate-400">
          Configure non-secret provider endpoints, models, timeouts, and test
          live provider connections through the local Node gateway.
        </p>
      </div>

      {error && <ErrorBanner message={error} onDismiss={clearError} />}

      {/* Gateway Status Banner */}
      <section
        aria-label="Local AI gateway status"
        className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4 ${
          gatewayHealth.online
            ? "border-emerald-500/30 bg-emerald-950/20"
            : "border-amber-500/30 bg-amber-950/20"
        }`}
      >
        <div className="flex items-center gap-3">
          <Server
            className={`h-5 w-5 shrink-0 ${
              gatewayHealth.online ? "text-emerald-400" : "text-amber-400"
            }`}
          />
          <div>
            <div className="text-sm font-semibold text-white">
              {gatewayHealth.online
                ? `Local AI Gateway Online (v${gatewayHealth.version ?? "0.2.0"})`
                : "Local AI Gateway Offline"}
            </div>
            <p className="text-xs text-slate-300">
              {gatewayHealth.online
                ? "Provider API keys remain isolated in the Node gateway process environment."
                : "Run npm run dev:gateway (or npm run dev:all) to enable live provider connection tests and streaming."}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void refreshGatewayStatus()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh Status
        </button>
      </section>

      {/* Preferences & Provider Config Form */}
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
              {providerReports.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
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
              {availableModels.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </div>

          <div>
            <label
              htmlFor="provider-endpoint-url"
              className="block text-xs font-medium tracking-wide text-slate-300 uppercase"
            >
              Provider Endpoint URL
            </label>
            <input
              id="provider-endpoint-url"
              type="url"
              value={currentEndpoint}
              onChange={(e) => handleEndpointChange(e.target.value)}
              placeholder={
                providerId === "generic-http"
                  ? "https://api.example.com/v1/chat/completions"
                  : selectedProvider?.defaultBaseUrl
              }
              className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="request-timeout-ms"
              className="block text-xs font-medium tracking-wide text-slate-300 uppercase"
            >
              Request Timeout (ms)
            </label>
            <input
              id="request-timeout-ms"
              type="number"
              min={2000}
              max={180000}
              step={1000}
              value={timeoutMs}
              onChange={(e) => setTimeoutMs(Number(e.target.value))}
              className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
            />
          </div>
        </div>

        {/* Generic HTTP Provider non-secret configuration */}
        {providerId === "generic-http" && (
          <div className="space-y-4 rounded-lg border border-slate-800 bg-slate-950/60 p-4">
            <h2 className="text-xs font-semibold tracking-wider text-indigo-300 uppercase">
              Generic HTTP Provider Options (SSRF Protected)
            </h2>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="generic-method"
                  className="block text-xs text-slate-300"
                >
                  HTTP Method
                </label>
                <select
                  id="generic-method"
                  value={genericHttp.method}
                  onChange={(e) =>
                    setGenericHttp((prev) => ({
                      ...prev,
                      method: e.target.value === "PUT" ? "PUT" : "POST",
                    }))
                  }
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-white"
                >
                  <option value="POST">POST</option>
                  <option value="PUT">PUT</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="generic-auth-mode"
                  className="block text-xs text-slate-300"
                >
                  Authentication Mode (Server Env Only)
                </label>
                <select
                  id="generic-auth-mode"
                  value={genericHttp.authMode}
                  onChange={(e) =>
                    setGenericHttp((prev) => ({
                      ...prev,
                      authMode: e.target.value as GenericHttpAuthMode,
                    }))
                  }
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-white"
                >
                  <option value="none">None</option>
                  <option value="bearer_env">Bearer Token (GENERIC_AI_API_KEY)</option>
                  <option value="header_env">Custom Header (GENERIC_AI_API_KEY)</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="generic-request-format"
                  className="block text-xs text-slate-300"
                >
                  Request Format
                </label>
                <select
                  id="generic-request-format"
                  value={genericHttp.requestFormat}
                  onChange={(e) =>
                    setGenericHttp((prev) => ({
                      ...prev,
                      requestFormat: e.target.value as GenericHttpRequestFormat,
                    }))
                  }
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-white"
                >
                  <option value="openai_chat">OpenAI Chat JSON</option>
                  <option value="json_prompt">Generic JSON Prompt</option>
                  <option value="custom_template">Custom JSON Template</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="generic-stream-format"
                  className="block text-xs text-slate-300"
                >
                  Streaming Format
                </label>
                <select
                  id="generic-stream-format"
                  value={genericHttp.streamFormat}
                  onChange={(e) =>
                    setGenericHttp((prev) => ({
                      ...prev,
                      streamFormat: e.target.value as GenericHttpStreamFormat,
                    }))
                  }
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-white"
                >
                  <option value="none">None (Non-streaming JSON)</option>
                  <option value="sse_openai">SSE (OpenAI delta format)</option>
                  <option value="ndjson">NDJSON (extract by responsePath)</option>
                </select>
              </div>

              <div className="sm:col-span-2">
                <label
                  htmlFor="generic-response-path"
                  className="block text-xs text-slate-300"
                >
                  Response JSON Path
                </label>
                <input
                  id="generic-response-path"
                  type="text"
                  value={genericHttp.responsePath}
                  onChange={(e) =>
                    setGenericHttp((prev) => ({
                      ...prev,
                      responsePath: e.target.value,
                    }))
                  }
                  placeholder="choices.0.message.content"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-xs text-white"
                />
              </div>
            </div>
          </div>
        )}

        {/* Credential Setup Guidance (Never accepts raw API keys in browser) */}
        <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-4">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
            <KeyRound className="h-4 w-4 text-cyan-400" />
            Credential Setup (Server-Side Only)
          </div>
          {selectedProvider?.credentialEnvVar ? (
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
              Set{" "}
              <code className="rounded bg-slate-800 px-1.5 py-0.5 text-indigo-300">
                {selectedProvider.credentialEnvVar}
              </code>{" "}
              in your local <code className="text-slate-200">.env</code> file
              (see <code className="text-slate-200">.env.example</code>) and
              restart the gateway. API keys are never stored in browser
              IndexedDB or project exports.
            </p>
          ) : (
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
              No API key is required for {selectedProvider?.name ?? providerId}.
              Local inference runs on your own hardware and consumes local
              compute and energy resources.
            </p>
          )}
        </div>

        {/* Connection Test Action + Diagnostics */}
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={testing}
            onClick={() => void handleTestConnection()}
            className="inline-flex items-center gap-2 rounded-lg border border-indigo-500/50 bg-indigo-500/15 px-4 py-2 text-xs font-semibold text-indigo-200 transition hover:bg-indigo-500/25 disabled:opacity-50"
          >
            {testing ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <PlugZap className="h-4 w-4" />
            )}
            {testing ? "Testing Connection..." : "Test Provider Connection"}
          </button>

          {testResult && (
            <div
              role="status"
              className={`flex-1 rounded-lg border px-3.5 py-2 text-xs ${
                testResult.ok
                  ? "border-emerald-500/40 bg-emerald-950/40 text-emerald-200"
                  : "border-rose-500/40 bg-rose-950/40 text-rose-200"
              }`}
            >
              <div className="flex items-center gap-2 font-medium">
                {testResult.ok ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                ) : (
                  <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
                )}
                <span>{testResult.message}</span>
                {testResult.latencyMs !== undefined && (
                  <span className="ml-auto text-[11px] opacity-80">
                    {testResult.latencyMs}ms
                  </span>
                )}
              </div>
              {testResult.error && (
                <p className="mt-1 text-[11px] text-rose-300">
                  Category: <code>{testResult.error.category}</code>
                </p>
              )}
              {testResult.discoveredModels &&
                testResult.discoveredModels.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {testResult.discoveredModels.slice(0, 8).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setModel(m)}
                        className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-cyan-300 hover:bg-slate-700"
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                )}
            </div>
          )}
        </div>

        {/* Deployment & Editor Preferences */}
        <div className="grid gap-5 border-t border-slate-800 pt-5 sm:grid-cols-2">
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

      {/* Live Streaming Playground */}
      <ProviderPlayground
        providerId={providerId}
        model={model}
        baseUrl={currentEndpoint}
        timeoutMs={timeoutMs}
        genericHttp={genericHttp}
      />

      {/* Registered AI Provider Capabilities */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-6">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <Cpu className="h-4 w-4 text-indigo-400" />
          Registered AI Providers ({providerReports.length})
        </div>
        <div className="mt-4 space-y-3">
          {providerReports.map((provider) => {
            const isReady = provider.status.availability === "ready";
            return (
              <div
                key={provider.id}
                className="rounded-lg border border-slate-800 bg-slate-950/60 p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-white">
                    {provider.name}
                  </h3>
                  <span
                    className={`rounded px-2 py-0.5 text-xs ${
                      isReady
                        ? "bg-emerald-500/15 text-emerald-300"
                        : "bg-slate-800 text-amber-300"
                    }`}
                  >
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
                    Model Discovery:{" "}
                    {provider.capabilities.supportsModelDiscovery ? "Yes" : "No"}
                  </span>
                  <span className="rounded bg-slate-800/80 px-2 py-0.5">
                    Execution:{" "}
                    {provider.capabilities.localExecution
                      ? "Local Hardware"
                      : "Remote API"}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Storage Diagnostics */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-6">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <Database className="h-4 w-4 text-emerald-400" />
          Storage Backend
        </div>
        <p className="mt-2 text-sm text-slate-200">{backendInfo.label}</p>
        <p className="mt-1 text-xs text-slate-400">{backendInfo.details}</p>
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
