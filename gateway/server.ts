import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import {
  type AICompletionMessage,
  type AICompletionRequest,
  type AIProviderConfig,
  type GenericHttpProviderConfig,
  NovaProviderError,
  type NovaStreamEvent,
} from "../src/core/ai/contracts.js";
import type {
  RuntimeBrowserDiagnosticInput,
  RuntimeFileInput,
  RuntimeStreamEvent,
} from "../src/core/runtime/contracts.js";
import { createDefaultServerProviderRegistry } from "./adapters/createDefaultAdapters.js";
import { normalizeThrownError } from "./errors.js";
import type { GatewayRuntimeContext, ServerProviderRegistry } from "./registry.js";
import { RuntimeManager } from "./runtime/runtimeManager.js";
import type { ProductionBuildConfig } from "../src/core/build/contracts.js";
import type {
  DeploymentTargetConfig,
  EnvironmentConfig,
  ExecuteDeploymentRequest,
  PromoteDeploymentRequest,
  RollbackDeploymentRequest,
} from "../src/core/deployment/contracts.js";
import type { ExportProjectOptions } from "../src/core/export/contracts.js";
import { ProductionBuildEngine } from "./build/productionBuildEngine.js";
import { DeploymentManager } from "./deployment/deploymentManager.js";
import { readConfiguredCredential } from "./env.js";
import { exportProjectToZip } from "./export/projectExporter.js";
import { NOVA_BUILDER_VERSION } from "./shared/version.js";
import { PostgresDatabaseAdapter } from "./runtime/postgresAdapter.js";
import { GitRepositoryManager } from "./git/gitRepositoryManager.js";
import { handleGitRoute } from "./git/gitRoutes.js";
import { VerificationRunner } from "./verification/verificationRunner.js";
import { handleVerificationRoute } from "./verification/verificationRoutes.js";
import { SandboxManager } from "./sandbox/sandboxManager.js";
import { handleSandboxRoute } from "./sandbox/sandboxRoutes.js";
import { WorkspaceSecurityError } from "./runtime/workspaceMaterializer.js";
import type { DnsLookupFn } from "./ssrfGuard.js";

export interface GatewayServerOptions {
  host?: string;
  port?: number;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  dnsLookup?: DnsLookupFn;
  registry?: ServerProviderRegistry;
  runtimeManager?: RuntimeManager;
  buildEngine?: ProductionBuildEngine;
  deploymentManager?: DeploymentManager;
  postgresAdapter?: PostgresDatabaseAdapter;
  gitManager?: GitRepositoryManager;
  verificationRunner?: VerificationRunner;
  sandboxManager?: SandboxManager;
  allowedOrigins?: string[];
  maxBodyBytes?: number;
}

const DEFAULT_ALLOWED_ORIGINS = [
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:4173",
  "http://127.0.0.1:4173",
];

const DEFAULT_MAX_BODY_BYTES = 256 * 1024;
const RUNTIME_MAX_BODY_BYTES = 4 * 1024 * 1024;
const FORBIDDEN_SECRET_KEYS = new Set(["apikey", "api_key", "secret", "token"]);

function parseAllowedOrigins(
  explicit: string[] | undefined,
  env: Record<string, string | undefined>
): Set<string> {
  if (explicit && explicit.length > 0) {
    return new Set(explicit.map((o) => o.trim()).filter(Boolean));
  }
  const fromEnv = env.NOVA_GATEWAY_ALLOWED_ORIGINS;
  if (fromEnv && fromEnv.trim()) {
    return new Set(
      fromEnv
        .split(",")
        .map((o) => o.trim())
        .filter(Boolean)
    );
  }
  return new Set(DEFAULT_ALLOWED_ORIGINS);
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  if (res.writableEnded) return;
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(payload));
}

async function readJsonBody(
  req: IncomingMessage,
  maxBytes: number,
  options: { allowPreviewTokenField?: boolean } = {}
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer);
    total += buf.length;
    if (total > maxBytes) {
      throw new NovaProviderError({
        category: "invalid_request",
        providerId: "gateway",
        statusCode: 413,
        retryable: false,
        message: `Request body exceeds maximum allowed size (${maxBytes} bytes).`,
      });
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new NovaProviderError({
      category: "invalid_request",
      providerId: "gateway",
      statusCode: 400,
      retryable: false,
      message: "Request body must be valid JSON.",
    });
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new NovaProviderError({
      category: "invalid_request",
      providerId: "gateway",
      statusCode: 400,
      retryable: false,
      message: "Request body must be a JSON object.",
    });
  }

  const record = parsed as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    const lower = key.toLowerCase();
    if (lower === "token" && options.allowPreviewTokenField) continue;
    if (FORBIDDEN_SECRET_KEYS.has(lower)) {
      throw new NovaProviderError({
        category: "invalid_request",
        providerId: "gateway",
        statusCode: 400,
        retryable: false,
        message:
          "API keys and secrets must not be sent from the browser. Configure credentials in the local gateway .env file.",
      });
    }
  }

  return record;
}

function validateMessages(raw: unknown, providerId: string): AICompletionMessage[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new NovaProviderError({
      category: "invalid_request",
      providerId,
      statusCode: 400,
      retryable: false,
      message: "messages must be a non-empty array.",
    });
  }
  const result: AICompletionMessage[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") {
      throw new NovaProviderError({
        category: "invalid_request",
        providerId,
        statusCode: 400,
        retryable: false,
        message: "Each message must be an object with role and content.",
      });
    }
    const { role, content } = item as { role?: unknown; content?: unknown };
    if (
      (role !== "system" && role !== "user" && role !== "assistant") ||
      typeof content !== "string"
    ) {
      throw new NovaProviderError({
        category: "invalid_request",
        providerId,
        statusCode: 400,
        retryable: false,
        message:
          'Each message must have role ("system" | "user" | "assistant") and string content.',
      });
    }
    result.push({ role, content });
  }
  return result;
}

function parseCompletionRequest(
  body: Record<string, unknown>
): AICompletionRequest {
  const providerId =
    typeof body.providerId === "string" ? body.providerId.trim() : "";
  const model = typeof body.model === "string" ? body.model.trim() : "";
  if (!providerId) {
    throw new NovaProviderError({
      category: "invalid_request",
      providerId: "gateway",
      statusCode: 400,
      retryable: false,
      message: "providerId is required.",
    });
  }
  if (!model) {
    throw new NovaProviderError({
      category: "invalid_request",
      providerId: "gateway",
      statusCode: 400,
      retryable: false,
      message: "model is required.",
    });
  }

  const messages = validateMessages(body.messages, providerId);
  const timeoutMs =
    typeof body.timeoutMs === "number" && Number.isFinite(body.timeoutMs)
      ? Math.min(180_000, Math.max(1_000, Math.round(body.timeoutMs)))
      : undefined;

  return {
    providerId,
    model,
    messages,
    temperature:
      typeof body.temperature === "number" ? body.temperature : undefined,
    maxTokens:
      typeof body.maxTokens === "number" ? Math.round(body.maxTokens) : undefined,
    baseUrl: typeof body.baseUrl === "string" ? body.baseUrl : undefined,
    timeoutMs,
    genericHttp: body.genericHttp as GenericHttpProviderConfig | undefined,
  };
}

function parseRuntimeFiles(raw: unknown): RuntimeFileInput[] {
  if (!Array.isArray(raw)) {
    throw new NovaProviderError({
      category: "invalid_request",
      providerId: "runtime",
      statusCode: 400,
      retryable: false,
      message: "files must be an array of { path, content } objects.",
    });
  }
  const files: RuntimeFileInput[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") {
      throw new NovaProviderError({
        category: "invalid_request",
        providerId: "runtime",
        statusCode: 400,
        retryable: false,
        message: "Each file must be an object with string path and content.",
      });
    }
    const { path: filePath, content } = item as {
      path?: unknown;
      content?: unknown;
    };
    if (typeof filePath !== "string" || typeof content !== "string") {
      throw new NovaProviderError({
        category: "invalid_request",
        providerId: "runtime",
        statusCode: 400,
        retryable: false,
        message: "Each file must have string path and content.",
      });
    }
    files.push({ path: filePath, content });
  }
  return files;
}

function requireProjectId(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new NovaProviderError({
      category: "invalid_request",
      providerId: "runtime",
      statusCode: 400,
      retryable: false,
      message: "projectId is required.",
    });
  }
  const trimmed = raw.trim();
  if (trimmed.includes("..") || trimmed.includes("/") || trimmed.includes("\\")) {
    throw new NovaProviderError({
      category: "invalid_request",
      providerId: "runtime",
      statusCode: 400,
      retryable: false,
      message: "projectId contains invalid path characters.",
    });
  }
  return trimmed;
}

function readTrimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readProjectName(body: Record<string, unknown>, projectId: string): string {
  const name = readTrimmedString(body.projectName);
  return name || projectId;
}

function sendError(res: ServerResponse, status: number, error: string): void {
  sendJson(res, status, { error });
}

/** Runs a route handler and maps thrown errors to a JSON error response. */
async function respondOrError(
  res: ServerResponse,
  status: number,
  fallbackMessage: string,
  handler: () => Promise<unknown>
): Promise<void> {
  try {
    sendJson(res, 200, await handler());
  } catch (err) {
    sendError(res, status, err instanceof Error ? err.message : fallbackMessage);
  }
}

export function createGatewayServer(options: GatewayServerOptions = {}): {
  server: Server;
  registry: ServerProviderRegistry;
  runtimeManager: RuntimeManager;
  buildEngine: ProductionBuildEngine;
  deploymentManager: DeploymentManager;
  postgresAdapter: PostgresDatabaseAdapter;
  gitManager: GitRepositoryManager;
  verificationRunner: VerificationRunner;
  sandboxManager: SandboxManager;
} {
  const env = options.env ?? process.env;

  // PostgreSQL connection string: prefer one entered in the DB panel for this
  // request (browser memory only), else the gateway server-side DATABASE_URL.
  const resolvePostgresConnectionString = (
    body: Record<string, unknown>
  ): string => {
    const entered =
      typeof body.connectionString === "string"
        ? body.connectionString.trim()
        : "";
    if (entered) return entered;
    return readConfiguredCredential("DATABASE_URL", env) ?? "";
  };
  const host = options.host ?? env.NOVA_GATEWAY_HOST ?? "127.0.0.1";
  const port = options.port ?? Number(env.NOVA_GATEWAY_PORT ?? 8787);
  const registry = options.registry ?? createDefaultServerProviderRegistry();
  const runtimeManager =
    options.runtimeManager ?? new RuntimeManager({ hostEnv: env });
  const buildEngine = options.buildEngine ?? new ProductionBuildEngine();
  const deploymentManager =
    options.deploymentManager ??
    new DeploymentManager({ env, fetchImpl: options.fetchImpl });
  const postgresAdapter =
    options.postgresAdapter ?? new PostgresDatabaseAdapter();
  const gitManager =
    options.gitManager ??
    new GitRepositoryManager({ env, dnsLookup: options.dnsLookup });
  const verificationRunner =
    options.verificationRunner ?? new VerificationRunner({ hostEnv: env });
  const sandboxManager =
    options.sandboxManager ?? new SandboxManager({ runtimeManager });
  const allowedOrigins = parseAllowedOrigins(options.allowedOrigins, env);
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;

  const ctx: GatewayRuntimeContext = {
    env,
    fetchImpl: options.fetchImpl ?? fetch,
    dnsLookup: options.dnsLookup,
    gatewayHost: host,
    gatewayPort: port,
  };

  const server = createServer((req, res) => {
    void handleRequest(req, res);
  });

  async function handleRequest(
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> {
    const origin = req.headers.origin;
    if (origin) {
      if (!allowedOrigins.has(origin)) {
        sendJson(res, 403, {
          error: {
            category: "invalid_request",
            providerId: "gateway",
            statusCode: 403,
            retryable: false,
            message: `Origin "${origin}" is not allowed by the local NOVA gateway.`,
          },
        });
        return;
      }
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    }

    if (req.method === "OPTIONS") {
      res.statusCode = 204;
      res.end();
      return;
    }

    const url = new URL(req.url ?? "/", `http://${host}:${port}`);
    const pathname = url.pathname;

    try {
      if (pathname.startsWith("/api/sandbox/")) {
        const handled = await handleSandboxRoute(
          req,
          res,
          pathname,
          url.searchParams,
          sandboxManager,
          {
            readJsonBody: (r, max) => readJsonBody(r, max),
            sendJson,
            sendError: (r, code, errCode, message) =>
              sendJson(r, code, { error: { code: errCode, message } }),
            maxBodyBytes,
          }
        );
        if (handled) return;
      }

      if (pathname.startsWith("/api/verification/")) {
        const handled = await handleVerificationRoute(
          req,
          res,
          pathname,
          url,
          verificationRunner,
          {
            readJsonBody: (r, max) => readJsonBody(r, max),
            sendJson,
          }
        );
        if (handled) return;
      }

      if (pathname.startsWith("/api/git/")) {
        const handled = await handleGitRoute(req, res, pathname, gitManager, {
          readJsonBody: (r, max) => readJsonBody(r, max),
          sendJson,
        });
        if (handled) return;
      }

      if (req.method === "GET" && pathname === "/api/health") {
        sendJson(res, 200, {
          status: "ok",
          service: "nova-builder-ai-gateway",
          version: NOVA_BUILDER_VERSION,
          runtimeEnabled: true,
          timestamp: new Date().toISOString(),
        });
        return;
      }

      // ---- Phase 5 Local Runtime Engine Endpoints ----

      if (req.method === "GET" && pathname === "/api/runtime/status") {
        const projectId = requireProjectId(url.searchParams.get("projectId"));
        sendJson(res, 200, runtimeManager.getStatus(projectId));
        return;
      }

      if (req.method === "POST" && pathname === "/api/runtime/start") {
        const body = await readJsonBody(
          req,
          Math.max(maxBodyBytes, RUNTIME_MAX_BODY_BYTES)
        );
        const projectId = requireProjectId(body.projectId);
        const files = parseRuntimeFiles(body.files);
        const controller = new AbortController();
        res.on("close", () => {
          if (!res.writableEnded) controller.abort();
        });
        const payload = await runtimeManager.start(
          projectId,
          files,
          body.config,
          controller.signal
        );
        sendJson(res, 200, payload);
        return;
      }

      if (req.method === "POST" && pathname === "/api/runtime/stop") {
        const body = await readJsonBody(req, maxBodyBytes);
        const projectId = requireProjectId(body.projectId);
        const payload = await runtimeManager.stop(projectId);
        sendJson(res, 200, payload);
        return;
      }

      if (req.method === "POST" && pathname === "/api/runtime/restart") {
        const body = await readJsonBody(
          req,
          Math.max(maxBodyBytes, RUNTIME_MAX_BODY_BYTES)
        );
        const projectId = requireProjectId(body.projectId);
        const files = parseRuntimeFiles(body.files);
        const controller = new AbortController();
        res.on("close", () => {
          if (!res.writableEnded) controller.abort();
        });
        const payload = await runtimeManager.restart(
          projectId,
          files,
          body.config,
          controller.signal
        );
        sendJson(res, 200, payload);
        return;
      }

      if (req.method === "POST" && pathname === "/api/runtime/sync") {
        const body = await readJsonBody(
          req,
          Math.max(maxBodyBytes, RUNTIME_MAX_BODY_BYTES)
        );
        const projectId = requireProjectId(body.projectId);
        const files = parseRuntimeFiles(body.files ?? []);
        const deletedPaths = Array.isArray(body.deletedPaths)
          ? body.deletedPaths.filter((p): p is string => typeof p === "string")
          : [];
        const result = await runtimeManager.syncFiles(
          projectId,
          files,
          deletedPaths
        );
        sendJson(res, 200, result);
        return;
      }

      if (req.method === "POST" && pathname === "/api/runtime/diagnostics/clear") {
        const body = await readJsonBody(req, maxBodyBytes);
        const projectId = requireProjectId(body.projectId);
        sendJson(res, 200, runtimeManager.clearDiagnostics(projectId));
        return;
      }

      if (req.method === "POST" && pathname === "/api/runtime/diagnostics/report") {
        const body = await readJsonBody(req, maxBodyBytes, {
          allowPreviewTokenField: true,
        });
        const projectId = requireProjectId(body.projectId);
        const input: RuntimeBrowserDiagnosticInput = {
          projectId,
          token: typeof body.token === "string" ? body.token : "",
          severity:
            body.severity === "warning" || body.severity === "info"
              ? body.severity
              : "error",
          category:
            typeof body.category === "string"
              ? (body.category as RuntimeBrowserDiagnosticInput["category"])
              : "runtime",
          message:
            typeof body.message === "string" && body.message.trim()
              ? body.message
              : "Runtime error reported by preview.",
          filePath: typeof body.filePath === "string" ? body.filePath : undefined,
          line: typeof body.line === "number" ? body.line : undefined,
          column: typeof body.column === "number" ? body.column : undefined,
          stack: typeof body.stack === "string" ? body.stack : undefined,
        };
        const diagnostic = runtimeManager.reportBrowserDiagnostic(input);
        sendJson(res, 200, { diagnostic });
        return;
      }

      if (req.method === "GET" && pathname === "/api/runtime/events") {
        const projectId = requireProjectId(url.searchParams.get("projectId"));
        res.statusCode = 200;
        res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache, no-transform");
        res.setHeader("Connection", "keep-alive");
        res.flushHeaders?.();

        const sendEvent = (event: RuntimeStreamEvent) => {
          if (res.writableEnded) return;
          res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
        };

        const current = runtimeManager.getStatus(projectId);
        sendEvent({ type: "status", status: current.status });

        const unsubscribe = runtimeManager.subscribe(projectId, sendEvent);
        const heartbeat = setInterval(() => {
          sendEvent({ type: "heartbeat", timestamp: new Date().toISOString() });
        }, 25_000);
        heartbeat.unref?.();

        req.on("close", () => {
          clearInterval(heartbeat);
          unsubscribe();
        });
        return;
      }

      // ---- Phase 6 Full-Stack Backend, Database, Dependency & API Endpoints ----

      if (req.method === "POST" && pathname === "/api/runtime/restart-service") {
        const body = await readJsonBody(
          req,
          Math.max(maxBodyBytes, RUNTIME_MAX_BODY_BYTES)
        );
        const projectId = requireProjectId(body.projectId);
        const service =
          body.service === "frontend" || body.service === "backend"
            ? body.service
            : null;
        if (!service) {
          sendJson(res, 400, { error: 'service must be "frontend" or "backend".' });
          return;
        }
        const files = parseRuntimeFiles(body.files);
        const controller = new AbortController();
        res.on("close", () => {
          if (!res.writableEnded) controller.abort();
        });
        const payload = await runtimeManager.restartService(
          projectId,
          service,
          files,
          body.config,
          controller.signal
        );
        sendJson(res, 200, payload);
        return;
      }

      if (req.method === "POST" && pathname === "/api/runtime/database/inspect") {
        const body = await readJsonBody(
          req,
          Math.max(maxBodyBytes, RUNTIME_MAX_BODY_BYTES)
        );
        const projectId = requireProjectId(body.projectId);
        const files = parseRuntimeFiles(body.files ?? []);
        sendJson(res, 200, runtimeManager.inspectDatabase(projectId, files));
        return;
      }

      if (req.method === "POST" && pathname === "/api/runtime/database/migrations/preview") {
        const body = await readJsonBody(
          req,
          Math.max(maxBodyBytes, RUNTIME_MAX_BODY_BYTES)
        );
        const projectId = requireProjectId(body.projectId);
        const files = parseRuntimeFiles(body.files ?? []);
        sendJson(res, 200, runtimeManager.previewMigrations(projectId, files));
        return;
      }

      if (req.method === "POST" && pathname === "/api/runtime/database/migrations/apply") {
        const body = await readJsonBody(
          req,
          Math.max(maxBodyBytes, RUNTIME_MAX_BODY_BYTES)
        );
        const projectId = requireProjectId(body.projectId);
        const files = parseRuntimeFiles(body.files ?? []);
        const confirmDestructive = body.confirmDestructive === true;
        try {
          const result = runtimeManager.applyMigrations(projectId, files, {
            confirmDestructive,
          });
          sendJson(res, 200, result);
        } catch (err) {
          sendJson(res, 400, {
            error: err instanceof Error ? err.message : "Migration failed.",
          });
        }
        return;
      }

      if (req.method === "POST" && pathname === "/api/runtime/database/sample") {
        const body = await readJsonBody(
          req,
          Math.max(maxBodyBytes, RUNTIME_MAX_BODY_BYTES)
        );
        const projectId = requireProjectId(body.projectId);
        const files = parseRuntimeFiles(body.files ?? []);
        const tableName =
          typeof body.tableName === "string" ? body.tableName : "";
        const limit = typeof body.limit === "number" ? body.limit : 25;
        try {
          sendJson(
            res,
            200,
            runtimeManager.getTableSample(projectId, files, tableName, limit)
          );
        } catch (err) {
          sendJson(res, 400, {
            error: err instanceof Error ? err.message : "Failed to query sample rows.",
          });
        }
        return;
      }

      if (req.method === "POST" && pathname === "/api/runtime/dependencies/plan") {
        const body = await readJsonBody(
          req,
          Math.max(maxBodyBytes, RUNTIME_MAX_BODY_BYTES)
        );
        const projectId = requireProjectId(body.projectId);
        const files = parseRuntimeFiles(body.files ?? []);
        sendJson(res, 200, runtimeManager.planDependencies(projectId, files));
        return;
      }

      if (req.method === "POST" && pathname === "/api/runtime/dependencies/install") {
        const body = await readJsonBody(
          req,
          Math.max(maxBodyBytes, RUNTIME_MAX_BODY_BYTES)
        );
        const projectId = requireProjectId(body.projectId);
        const files = parseRuntimeFiles(body.files ?? []);
        const approved = body.approved === true;
        const packages = Array.isArray(body.packages)
          ? body.packages.filter(
              (p): p is { name: string; version: string } =>
                typeof p === "object" &&
                p !== null &&
                typeof (p as Record<string, unknown>).name === "string" &&
                typeof (p as Record<string, unknown>).version === "string"
            )
          : undefined;
        const controller = new AbortController();
        res.on("close", () => {
          if (!res.writableEnded) controller.abort();
        });
        const result = await runtimeManager.installDependencies(projectId, files, {
          approved,
          packages,
          signal: controller.signal,
        });
        sendJson(res, result.state === "succeeded" ? 200 : 400, result);
        return;
      }

      if (req.method === "POST" && pathname === "/api/runtime/api-test") {
        const body = await readJsonBody(req, maxBodyBytes, {
          allowPreviewTokenField: true,
        });
        const projectId = requireProjectId(body.projectId);
        const method =
          body.method === "GET" ||
          body.method === "POST" ||
          body.method === "PUT" ||
          body.method === "PATCH" ||
          body.method === "DELETE"
            ? body.method
            : "GET";
        const apiPath = typeof body.path === "string" ? body.path : "/api/health";
        const headers =
          body.headers && typeof body.headers === "object" && !Array.isArray(body.headers)
            ? (body.headers as Record<string, string>)
            : undefined;
        const rawBody = typeof body.body === "string" ? body.body : undefined;
        const viaProxy = body.viaProxy !== false;
        try {
          const result = await runtimeManager.testApiEndpoint({
            projectId,
            method,
            path: apiPath,
            headers,
            body: rawBody,
            viaProxy,
          });
          sendJson(res, 200, result);
        } catch (err) {
          sendJson(res, 400, {
            error: err instanceof Error ? err.message : "API test failed.",
          });
        }
        return;
      }

      if (req.method === "DELETE" && pathname === "/api/runtime/project") {
        const projectId = requireProjectId(url.searchParams.get("projectId"));
        await runtimeManager.cleanupProject(projectId);
        sendJson(res, 200, { cleaned: true });
        return;
      }

      // ---- Phase 7 Production Build, Portable Export, Deployment & PostgreSQL Endpoints ----

      if (req.method === "POST" && pathname === "/api/build/start") {
        const body = await readJsonBody(
          req,
          Math.max(maxBodyBytes, RUNTIME_MAX_BODY_BYTES)
        );
        const projectId = requireProjectId(body.projectId);
        const projectName = readProjectName(body, projectId);
        const files = parseRuntimeFiles(body.files ?? []);
        const rawCfg =
          isPlainObject(body.config)
            ? (body.config as Record<string, unknown>)
            : {};
        const target =
          rawCfg.target === "frontend" ||
          rawCfg.target === "backend" ||
          rawCfg.target === "fullstack"
            ? rawCfg.target
            : "frontend";
        const config: ProductionBuildConfig = {
          target,
          minify: rawCfg.minify !== false,
          sourcemap: rawCfg.sourcemap !== false,
          nodeEnv: rawCfg.nodeEnv === "staging" ? "staging" : "production",
          publicEnv:
            isPlainObject(rawCfg.publicEnv)
              ? (rawCfg.publicEnv as Record<string, string>)
              : undefined,
        };
        const record = await buildEngine.runBuild({
          projectId,
          projectName,
          files,
          config,
        });
        sendJson(res, 200, record);
        return;
      }

      if (req.method === "POST" && pathname === "/api/build/cancel") {
        const body = await readJsonBody(req, maxBodyBytes);
        const projectId = requireProjectId(body.projectId);
        const cancelled = buildEngine.cancelBuild(projectId);
        sendJson(res, 200, cancelled);
        return;
      }

      if (req.method === "GET" && pathname === "/api/build/history") {
        const projectId = requireProjectId(url.searchParams.get("projectId"));
        sendJson(res, 200, buildEngine.getHistory(projectId));
        return;
      }

      if (req.method === "POST" && pathname === "/api/export/zip") {
        const body = await readJsonBody(
          req,
          Math.max(maxBodyBytes, RUNTIME_MAX_BODY_BYTES)
        );
        const projectId = requireProjectId(body.projectId);
        const projectName = readProjectName(body, projectId);
        const files = parseRuntimeFiles(body.files ?? []);
        const optionsObj =
          isPlainObject(body.options)
            ? (body.options as ExportProjectOptions)
            : undefined;
        const exported = await exportProjectToZip({
          projectId,
          projectName,
          files,
          options: optionsObj,
        });
        sendJson(res, 200, exported);
        return;
      }

      if (req.method === "GET" && pathname === "/api/deploy/providers") {
        sendJson(res, 200, {
          providers: deploymentManager.listProviders(),
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/deploy/validate") {
        const body = await readJsonBody(req, maxBodyBytes);
        const providerId = readTrimmedString(body.providerId);
        const config = body.config as DeploymentTargetConfig;
        if (!providerId || !config || typeof config !== "object") {
          sendError(res, 400, "providerId and config are required.");
          return;
        }
        sendJson(res, 200, deploymentManager.validateConfig(providerId, config));
        return;
      }

      if (req.method === "POST" && pathname === "/api/deploy/execute") {
        const body = await readJsonBody(
          req,
          Math.max(maxBodyBytes, RUNTIME_MAX_BODY_BYTES)
        );
        const providerId = readTrimmedString(body.providerId);
        const projectId = requireProjectId(body.projectId);
        const projectName = readProjectName(body, projectId);
        const files = parseRuntimeFiles(body.files ?? []);
        const config = body.config as DeploymentTargetConfig;
        const mode = body.mode === "deploy" ? "deploy" : "prepare";
        const confirmed = body.confirmed === true;
        const privateEnv =
          isPlainObject(body.privateEnv)
            ? (body.privateEnv as Record<string, string>)
            : undefined;
        const execReq: ExecuteDeploymentRequest = {
          providerId,
          projectId,
          projectName,
          files,
          config,
          mode,
          confirmed,
          privateEnv,
        };
        const record = await deploymentManager.execute(execReq);
        sendJson(res, 200, record);
        return;
      }

      if (req.method === "POST" && pathname === "/api/deploy/cancel") {
        const body = await readJsonBody(req, maxBodyBytes);
        const deploymentId = readTrimmedString(body.deploymentId);
        if (!deploymentId) {
          sendError(res, 400, "deploymentId is required.");
          return;
        }
        await respondOrError(res, 400, "Cancel failed.", () =>
          deploymentManager.cancel(deploymentId)
        );
        return;
      }

      if (req.method === "GET" && pathname === "/api/deploy/history") {
        const projectId = requireProjectId(url.searchParams.get("projectId"));
        sendJson(res, 200, {
          projectId,
          deployments: deploymentManager.getHistory(projectId),
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/deploy/status") {
        const deploymentId = url.searchParams.get("deploymentId")?.trim() ?? "";
        if (!deploymentId) {
          sendError(res, 400, "deploymentId is required.");
          return;
        }
        await respondOrError(res, 404, "Deployment not found.", () =>
          deploymentManager.refreshStatus(deploymentId)
        );
        return;
      }

      if (req.method === "GET" && pathname === "/api/deploy/environments") {
        const projectId = requireProjectId(url.searchParams.get("projectId"));
        sendJson(res, 200, {
          environments: deploymentManager.getEnvironments(projectId),
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/deploy/environments") {
        const body = await readJsonBody(req, maxBodyBytes);
        const projectId = requireProjectId(body.projectId);
        const envConfig = body.environment as Omit<EnvironmentConfig, "updatedAt"> | undefined;
        if (!envConfig || typeof envConfig !== "object") {
          sendError(res, 400, "environment configuration is required.");
          return;
        }
        await respondOrError(res, 400, "Invalid environment configuration.", async () =>
          deploymentManager.saveEnvironment(projectId, envConfig)
        );
        return;
      }

      if (req.method === "POST" && pathname === "/api/deploy/health") {
        const body = await readJsonBody(req, maxBodyBytes);
        const deploymentId = readTrimmedString(body.deploymentId);
        if (!deploymentId) {
          sendError(res, 400, "deploymentId is required.");
          return;
        }
        const healthCheckPath = readTrimmedString(body.healthCheckPath) || undefined;
        await respondOrError(res, 404, "Deployment not found.", () =>
          deploymentManager.checkHealth(deploymentId, healthCheckPath)
        );
        return;
      }

      if (req.method === "POST" && pathname === "/api/deploy/promote") {
        const body = await readJsonBody(req, maxBodyBytes);
        const reqPayload: PromoteDeploymentRequest = {
          projectId: requireProjectId(body.projectId),
          sourceDeploymentId: readTrimmedString(body.sourceDeploymentId),
          targetEnvironment:
            body.targetEnvironment === "staging" ? "staging" : "production",
          confirmed: body.confirmed === true,
          targetName: readTrimmedString(body.targetName) || undefined,
          customDomain: readTrimmedString(body.customDomain) || undefined,
        };
        if (!reqPayload.sourceDeploymentId) {
          sendError(res, 400, "sourceDeploymentId is required.");
          return;
        }
        await respondOrError(res, 400, "Promotion failed.", () =>
          deploymentManager.promote(reqPayload)
        );
        return;
      }

      if (req.method === "POST" && pathname === "/api/deploy/rollback") {
        const body = await readJsonBody(req, maxBodyBytes);
        const reqPayload: RollbackDeploymentRequest = {
          projectId: requireProjectId(body.projectId),
          targetDeploymentId: readTrimmedString(body.targetDeploymentId),
          confirmed: body.confirmed === true,
          reason: readTrimmedString(body.reason) || undefined,
        };
        if (!reqPayload.targetDeploymentId) {
          sendError(res, 400, "targetDeploymentId is required.");
          return;
        }
        await respondOrError(res, 400, "Rollback failed.", () =>
          deploymentManager.rollback(reqPayload)
        );
        return;
      }

      if (req.method === "POST" && pathname === "/api/deploy/cancel") {
        const body = await readJsonBody(req, maxBodyBytes);
        const deploymentId = readTrimmedString(body.deploymentId);
        if (!deploymentId) {
          sendError(res, 400, "deploymentId is required.");
          return;
        }
        await respondOrError(res, 400, "Cancellation failed.", () =>
          deploymentManager.cancel(deploymentId)
        );
        return;
      }

      if (req.method === "POST" && pathname === "/api/database/postgres/health") {
        const healthBody = await readJsonBody(req, maxBodyBytes);
        const connStr = resolvePostgresConnectionString(healthBody);
        const health = await postgresAdapter.checkHealth(connStr);
        sendJson(res, 200, health);
        return;
      }

      if (req.method === "POST" && pathname === "/api/database/postgres/inspect") {
        const body = await readJsonBody(
          req,
          Math.max(maxBodyBytes, RUNTIME_MAX_BODY_BYTES)
        );
        const files = parseRuntimeFiles(body.files ?? []);
        const connStr = resolvePostgresConnectionString(body);
        await respondOrError(res, 400, "PostgreSQL inspection failed.", () =>
          postgresAdapter.inspectSchema(connStr, files)
        );
        return;
      }

      if (
        req.method === "POST" &&
        pathname === "/api/database/postgres/migrations/preview"
      ) {
        const body = await readJsonBody(
          req,
          Math.max(maxBodyBytes, RUNTIME_MAX_BODY_BYTES)
        );
        const files = parseRuntimeFiles(body.files ?? []);
        const connStr = resolvePostgresConnectionString(body);
        await respondOrError(
          res,
          400,
          "PostgreSQL migration preview failed.",
          () => postgresAdapter.previewMigrations(connStr, files)
        );
        return;
      }

      if (
        req.method === "POST" &&
        pathname === "/api/database/postgres/migrations/apply"
      ) {
        const body = await readJsonBody(
          req,
          Math.max(maxBodyBytes, RUNTIME_MAX_BODY_BYTES)
        );
        const files = parseRuntimeFiles(body.files ?? []);
        const confirmDestructive = body.confirmDestructive === true;
        const connStr = resolvePostgresConnectionString(body);
        await respondOrError(
          res,
          400,
          "PostgreSQL migration apply failed.",
          () =>
            postgresAdapter.applyMigrations(connStr, files, {
              confirmDestructive,
            })
        );
        return;
      }

      if (req.method === "POST" && pathname === "/api/database/postgres/sample") {
        const body = await readJsonBody(req, maxBodyBytes);
        const tableName =
          readTrimmedString(body.tableName);
        const limit = typeof body.limit === "number" ? body.limit : 20;
        const connStr = resolvePostgresConnectionString(body);
        await respondOrError(res, 400, "PostgreSQL sample query failed.", () =>
          postgresAdapter.getTableSample(connStr, tableName, limit)
        );
        return;
      }

            // ---- Phase 2 AI Provider Gateway Endpoints ----

      if (req.method === "GET" && pathname === "/api/ai/providers") {
        sendJson(res, 200, {
          providers: registry.discoverCapabilities(ctx),
        });
        return;
      }

      const testMatch = pathname.match(/^\/api\/ai\/providers\/([^/]+)\/test$/);
      if (req.method === "POST" && testMatch?.[1]) {
        const providerId = decodeURIComponent(testMatch[1]);
        const adapter = registry.get(providerId);
        if (!adapter) {
          sendJson(res, 404, {
            error: {
              category: "configuration_error",
              providerId,
              statusCode: 404,
              retryable: false,
              message: `Unknown AI provider "${providerId}".`,
            },
          });
          return;
        }

        const body = await readJsonBody(req, maxBodyBytes);
        const config: AIProviderConfig = {
          providerId,
          model: typeof body.model === "string" ? body.model : "",
          baseUrl: typeof body.baseUrl === "string" ? body.baseUrl : undefined,
          timeoutMs:
            typeof body.timeoutMs === "number" ? body.timeoutMs : undefined,
          genericHttp: body.genericHttp as GenericHttpProviderConfig | undefined,
        };

        const controller = new AbortController();
        res.on("close", () => {
          if (!res.writableEnded) controller.abort();
        });

        const result = await adapter.testConnection(
          config,
          ctx,
          controller.signal
        );
        sendJson(res, 200, result);
        return;
      }

      if (req.method === "POST" && pathname === "/api/ai/generate") {
        const body = await readJsonBody(req, maxBodyBytes);
        const completionReq = parseCompletionRequest(body);
        const adapter = registry.get(completionReq.providerId);
        if (!adapter) {
          sendJson(res, 404, {
            error: {
              category: "configuration_error",
              providerId: completionReq.providerId,
              statusCode: 404,
              retryable: false,
              message: `Unknown AI provider "${completionReq.providerId}".`,
            },
          });
          return;
        }

        const controller = new AbortController();
        res.on("close", () => {
          if (!res.writableEnded) controller.abort();
        });

        const response = await adapter.generate(
          completionReq,
          ctx,
          controller.signal
        );
        sendJson(res, 200, response);
        return;
      }

      if (req.method === "POST" && pathname === "/api/ai/stream") {
        const body = await readJsonBody(req, maxBodyBytes);
        const completionReq = parseCompletionRequest(body);
        const adapter = registry.get(completionReq.providerId);
        if (!adapter) {
          sendJson(res, 404, {
            error: {
              category: "configuration_error",
              providerId: completionReq.providerId,
              statusCode: 404,
              retryable: false,
              message: `Unknown AI provider "${completionReq.providerId}".`,
            },
          });
          return;
        }

        res.statusCode = 200;
        res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache, no-transform");
        res.setHeader("Connection", "keep-alive");
        res.flushHeaders?.();

        const controller = new AbortController();
        res.on("close", () => {
          if (!res.writableEnded) controller.abort();
        });

        const emit = (event: NovaStreamEvent) => {
          if (res.writableEnded || controller.signal.aborted) return;
          res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
        };

        await adapter.stream(completionReq, ctx, emit, controller.signal);

        if (!res.writableEnded) {
          res.end();
        }
        return;
      }

      sendJson(res, 404, {
        error: {
          category: "invalid_request",
          providerId: "gateway",
          statusCode: 404,
          retryable: false,
          message: `Route not found: ${req.method} ${pathname}`,
        },
      });
    } catch (err) {
      if (err instanceof WorkspaceSecurityError) {
        sendJson(res, 403, {
          error: {
            category: "invalid_request",
            providerId: "runtime",
            statusCode: 403,
            retryable: false,
            message: err.message,
          },
        });
        return;
      }

      const normalized = normalizeThrownError("gateway", err, env);
      const status =
        normalized.statusCode ??
        (normalized.category === "invalid_request"
          ? 400
          : normalized.category === "missing_credential" ||
              normalized.category === "authentication_error"
            ? 401
            : normalized.category === "rate_limit"
              ? 429
              : normalized.category === "timeout"
                ? 504
                : 502);
      sendJson(res, status, { error: normalized.toJSON() });
    }
  }

  return { server, registry, runtimeManager, buildEngine, deploymentManager, postgresAdapter, gitManager, verificationRunner, sandboxManager };
}
