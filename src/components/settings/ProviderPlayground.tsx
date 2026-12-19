import { useRef, useState, type FormEvent } from "react";
import { AlertCircle, Loader2, Play, Square, Terminal } from "lucide-react";
import type {
  GenericHttpProviderConfig,
  NovaProviderErrorPayload,
} from "../../core/ai/contracts";
import { useApp } from "../../state/appServices";

interface ProviderPlaygroundProps {
  providerId: string;
  model: string;
  baseUrl?: string;
  timeoutMs: number;
  genericHttp?: GenericHttpProviderConfig;
}

export function ProviderPlayground({
  providerId,
  model,
  baseUrl,
  timeoutMs,
  genericHttp,
}: ProviderPlaygroundProps) {
  const { gatewayClient, gatewayHealth } = useApp();
  const [prompt, setPrompt] = useState(
    "Reply in one sentence confirming you are connected to NOVA BUILDER."
  );
  const [output, setOutput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [streamError, setStreamError] = useState<NovaProviderErrorPayload | null>(
    null
  );
  const abortRef = useRef<AbortController | null>(null);

  const handleCancel = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
  };

  const handleRun = async (event: FormEvent) => {
    event.preventDefault();
    if (!prompt.trim() || streaming) return;

    const controller = new AbortController();
    abortRef.current = controller;
    setStreaming(true);
    setOutput("");
    setLatencyMs(null);
    setStreamError(null);

    try {
      await gatewayClient.stream(
        {
          providerId,
          model,
          messages: [{ role: "user", content: prompt.trim() }],
          baseUrl: baseUrl?.trim() || undefined,
          timeoutMs,
          genericHttp: providerId === "generic-http" ? genericHttp : undefined,
        },
        (evt) => {
          if (evt.type === "delta") {
            setOutput((prev) => prev + evt.content);
          } else if (evt.type === "done") {
            setOutput(evt.content);
            setLatencyMs(evt.latencyMs);
          } else if (evt.type === "error") {
            setStreamError(evt.error);
          }
        },
        controller.signal
      );
    } finally {
      abortRef.current = null;
      setStreaming(false);
    }
  };

  return (
    <section
      aria-label="Streaming provider playground"
      className="rounded-xl border border-slate-800 bg-slate-900/60 p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <Terminal className="h-4 w-4 text-indigo-400" />
          Streaming Request Playground
        </div>
        <span className="text-xs text-slate-400">
          Target: <code className="text-indigo-300">{providerId}</code> /{" "}
          <code className="text-cyan-300">{model || "(unset)"}</code>
        </span>
      </div>

      <p className="mt-1 text-xs text-slate-400">
        Sends a live streaming request through the local Node gateway using the
        active provider configuration.
      </p>

      <form onSubmit={handleRun} className="mt-4 space-y-3">
        <div>
          <label
            htmlFor="playground-prompt"
            className="block text-xs font-medium tracking-wide text-slate-300 uppercase"
          >
            Test Prompt
          </label>
          <textarea
            id="playground-prompt"
            rows={2}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Enter a short prompt to test streaming..."
            className="mt-1.5 w-full resize-y rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="submit"
            disabled={streaming || !gatewayHealth.online || !model.trim()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {streaming ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            {streaming ? "Streaming..." : "Stream Test Request"}
          </button>

          {streaming && (
            <button
              type="button"
              onClick={handleCancel}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-950/60 px-3 py-2 text-xs font-medium text-rose-200 transition hover:bg-rose-900/60"
            >
              <Square className="h-3 w-3" />
              Cancel
            </button>
          )}

          {latencyMs !== null && (
            <span className="text-xs text-emerald-400">
              Completed in {latencyMs}ms
            </span>
          )}
        </div>
      </form>

      {streamError && (
        <div
          role="alert"
          className="mt-4 rounded-lg border border-rose-500/40 bg-rose-950/50 p-3 text-xs text-rose-200"
        >
          <div className="flex items-center gap-2 font-semibold text-rose-300">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{streamError.category}</span>
          </div>
          <p className="mt-1">{streamError.message}</p>
        </div>
      )}

      {output && (
        <div className="mt-4 rounded-lg border border-slate-800 bg-slate-950 p-3.5">
          <div className="mb-1.5 text-[11px] font-medium tracking-wide text-slate-400 uppercase">
            Stream Output
          </div>
          <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-slate-100">
            {output}
          </pre>
        </div>
      )}
    </section>
  );
}
