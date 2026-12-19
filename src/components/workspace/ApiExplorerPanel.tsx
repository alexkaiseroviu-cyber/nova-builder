import { useMemo, useState } from "react";
import {
  FileCode2,
  Lock,
  Play,
  RefreshCw,
  Server,
  Sparkles,
} from "lucide-react";
import {
  buildOpenApiDocument,
  discoverApiRoutes,
} from "../../core/fullstack/apiContract";
import type {
  ApiTestResponse,
  RuntimeFileInput,
  RuntimeStatusSnapshot,
} from "../../core/runtime/contracts";
import type { RuntimeClient } from "../../core/runtime/runtimeClient";

interface ApiExplorerPanelProps {
  projectId: string;
  projectName: string;
  files: RuntimeFileInput[];
  status: RuntimeStatusSnapshot;
  gatewayReachable: boolean;
  runtimeClient: RuntimeClient;
  onJumpToFile: (filePath: string) => void;
  onRequestAiApiGeneration: (prompt: string) => void;
}

const METHOD_COLORS: Record<string, string> = {
  GET: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  POST: "bg-indigo-500/15 text-indigo-300 border-indigo-500/30",
  PUT: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  PATCH: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  DELETE: "bg-rose-500/15 text-rose-300 border-rose-500/30",
};

export function ApiExplorerPanel({
  projectId,
  projectName,
  files,
  status,
  gatewayReachable,
  runtimeClient,
  onJumpToFile,
  onRequestAiApiGeneration,
}: ApiExplorerPanelProps) {
  const routes = useMemo(() => discoverApiRoutes(files), [files]);
  const openApiJson = useMemo(
    () => JSON.stringify(buildOpenApiDocument(projectName, routes), null, 2),
    [projectName, routes]
  );

  const [method, setMethod] = useState<"GET" | "POST" | "PUT" | "PATCH" | "DELETE">("GET");
  const [path, setPath] = useState<string>(routes[0]?.path ?? "/api/health");
  const [bearerToken, setBearerToken] = useState("");
  const [requestBody, setRequestBody] = useState("{\n  \n}");
  const [showOpenApi, setShowOpenApi] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [response, setResponse] = useState<ApiTestResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isBackendRunning =
    status.state === "running" &&
    (Boolean(status.backend?.url) || Boolean(status.previewUrl));

  const handleSend = async () => {
    if (!gatewayReachable || !isBackendRunning || isSending) return;
    setIsSending(true);
    setError(null);
    try {
      const headers: Record<string, string> = {};
      if (bearerToken.trim()) {
        headers.Authorization = `Bearer ${bearerToken.trim()}`;
      }
      const result = await runtimeClient.testApiEndpoint({
        projectId,
        method,
        path: path.trim() || "/api/health",
        headers,
        body: method !== "GET" ? requestBody : undefined,
        viaProxy: Boolean(status.previewUrl),
      });
      setResponse(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed.");
      setResponse(null);
    } finally {
      setIsSending(false);
    }
  };

  return (
    <div className="flex h-full flex-col bg-slate-950 text-slate-200">
      <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900/70 px-3 py-2">
        <div className="flex items-center gap-2">
          <Server className="h-4 w-4 text-indigo-400" />
          <span className="text-xs font-semibold text-white">API Explorer</span>
          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
            {routes.length} route{routes.length === 1 ? "" : "s"}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowOpenApi((prev) => !prev)}
            className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
          >
            {showOpenApi ? "Hide OpenAPI" : "OpenAPI 3.1"}
          </button>
          <button
            type="button"
            onClick={() =>
              onRequestAiApiGeneration(
                "Add a new REST API route to the backend with input validation, shared TypeScript types, and frontend integration."
              )
            }
            className="inline-flex items-center gap-1 rounded bg-indigo-600/90 px-2 py-1 text-[11px] font-medium text-white hover:bg-indigo-500"
          >
            <Sparkles className="h-3 w-3" />
            AI Route
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        {showOpenApi && (
          <div className="rounded-lg border border-slate-800 bg-slate-900/80 p-2.5">
            <div className="mb-1.5 text-[11px] font-semibold text-slate-300">
              Generated OpenAPI 3.1 Contract
            </div>
            <pre className="max-h-48 overflow-auto font-mono text-[11px] text-slate-300">
              {openApiJson}
            </pre>
          </div>
        )}

        <div>
          <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
            Discovered Endpoints
          </div>
          {routes.length === 0 ? (
            <p className="rounded-lg border border-dashed border-slate-800 p-3 text-xs text-slate-400">
              No backend HTTP routes detected yet. Add routes in{" "}
              <code className="font-mono text-slate-300">backend/src/server.ts</code>{" "}
              or click <strong>AI Route</strong> to generate one.
            </p>
          ) : (
            <ul className="space-y-1">
              {routes.map((route) => {
                const key = `${route.method}:${route.path}`;
                return (
                  <li
                    key={key}
                    className="flex items-center justify-between gap-2 rounded-md border border-slate-800/80 bg-slate-900/50 px-2.5 py-1.5"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if (
                          route.method === "GET" ||
                          route.method === "POST" ||
                          route.method === "PUT" ||
                          route.method === "PATCH" ||
                          route.method === "DELETE"
                        ) {
                          setMethod(route.method);
                        }
                        setPath(route.path);
                      }}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      <span
                        className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                          METHOD_COLORS[route.method] ?? "border-slate-700 bg-slate-800 text-slate-300"
                        }`}
                      >
                        {route.method}
                      </span>
                      <span className="truncate font-mono text-xs text-slate-200">
                        {route.path}
                      </span>
                      {route.requiresAuth && (
                        <span
                          title="Requires authentication"
                          className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1 py-0.5 text-[10px] text-amber-300"
                        >
                          <Lock className="h-2.5 w-2.5" />
                          Auth
                        </span>
                      )}
                    </button>
                    {route.sourceFile && (
                      <button
                        type="button"
                        onClick={() => onJumpToFile(route.sourceFile!)}
                        title={`Open ${route.sourceFile}`}
                        className="text-slate-400 hover:text-indigo-300"
                      >
                        <FileCode2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
              Live Request Tester {status.previewUrl ? "(via /api proxy)" : "(direct loopback)"}
            </span>
            {!isBackendRunning && (
              <span className="text-[11px] text-amber-400">
                Start Backend or Full Stack to test
              </span>
            )}
          </div>

          <div className="flex gap-1.5">
            <select
              aria-label="HTTP method"
              value={method}
              onChange={(e) =>
                setMethod(
                  e.target.value as "GET" | "POST" | "PUT" | "PATCH" | "DELETE"
                )
              }
              className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-xs text-white"
            >
              <option value="GET">GET</option>
              <option value="POST">POST</option>
              <option value="PUT">PUT</option>
              <option value="PATCH">PATCH</option>
              <option value="DELETE">DELETE</option>
            </select>
            <input
              aria-label="API path"
              value={path}
              onChange={(e) => setPath(e.target.value)}
              placeholder="/api/health"
              className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-white"
            />
            <button
              type="button"
              disabled={!isBackendRunning || !gatewayReachable || isSending}
              onClick={() => void handleSend()}
              className="inline-flex items-center gap-1 rounded bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isSending ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
              Send
            </button>
          </div>

          <div className="mt-2">
            <input
              aria-label="Bearer token"
              type="password"
              value={bearerToken}
              onChange={(e) => setBearerToken(e.target.value)}
              placeholder="Optional Bearer token (masked, never logged)"
              className="w-full rounded border border-slate-800 bg-slate-950 px-2.5 py-1 font-mono text-[11px] text-slate-200 placeholder-slate-500"
            />
          </div>

          {method !== "GET" && (
            <textarea
              aria-label="JSON request body"
              rows={4}
              value={requestBody}
              onChange={(e) => setRequestBody(e.target.value)}
              className="mt-2 w-full rounded border border-slate-800 bg-slate-950 p-2 font-mono text-[11px] text-slate-200"
            />
          )}

          {error && (
            <div className="mt-2 rounded border border-rose-500/40 bg-rose-950/50 p-2 text-xs text-rose-200">
              {error}
            </div>
          )}

          {response && (
            <div className="mt-2.5 rounded border border-slate-800 bg-slate-950 p-2.5">
              <div className="mb-1.5 flex items-center justify-between text-[11px]">
                <span
                  className={`font-mono font-semibold ${
                    response.ok ? "text-emerald-400" : "text-rose-400"
                  }`}
                >
                  HTTP {response.status} {response.statusText}
                </span>
                <span className="font-mono text-slate-400">
                  {response.durationMs}ms
                </span>
              </div>
              <pre className="max-h-48 overflow-auto font-mono text-[11px] text-slate-200">
                {response.body || "(empty body)"}
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
