import { randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import http, {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import path from "node:path";
import * as esbuild from "esbuild";
import { buildVisualEditorBridgeScript } from "../../src/core/visual-editor/previewBridge.js";
import { instrumentSourceForPreview } from "../../src/core/visual-editor/sourceInstrumentation.js";

const workspaceRootRaw = process.env.NOVA_RUNTIME_WORKSPACE;
const requestedPort = Number(process.env.NOVA_RUNTIME_PORT ?? "0");
const runtimeToken = process.env.NOVA_RUNTIME_TOKEN ?? "";
const adapterId = process.env.NOVA_RUNTIME_ADAPTER ?? "vite-react";
const resolveRoot = process.env.NOVA_RUNTIME_RESOLVE_ROOT ?? process.cwd();
const frontendSubdir = (process.env.NOVA_RUNTIME_FRONTEND_ROOT ?? "").replace(
  /^\/+|\/+$/g,
  ""
);

if (!workspaceRootRaw || !existsSync(workspaceRootRaw)) {
  console.error("[NOVA Runtime Worker] Missing or invalid NOVA_RUNTIME_WORKSPACE.");
  process.exit(1);
}

const workspaceRoot = realpathSync(workspaceRootRaw);
const frontendRoot = frontendSubdir
  ? path.resolve(workspaceRoot, frontendSubdir)
  : workspaceRoot;

if (
  frontendRoot !== workspaceRoot &&
  !frontendRoot.startsWith(workspaceRoot + path.sep)
) {
  console.error("[NOVA Runtime Worker] Invalid NOVA_RUNTIME_FRONTEND_ROOT.");
  process.exit(1);
}

const nodeModulesPath = path.join(resolveRoot, "node_modules");
const MAX_PROXY_BODY_BYTES = 2 * 1024 * 1024; // 2 MB

function parseLoopbackBackendUrl(raw: string | undefined): URL | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost") &&
      parsed.port
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

let backendTargetUrl: URL | null = parseLoopbackBackendUrl(
  process.env.NOVA_RUNTIME_BACKEND_URL
);

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

const hmrClients = new Set<ServerResponse>();

function emitStructuredDiagnostic(payload: {
  severity: "error" | "warning" | "info";
  category: string;
  message: string;
  serviceType?: "frontend" | "backend" | "proxy";
  filePath?: string;
  line?: number;
  column?: number;
  method?: string;
  route?: string;
  errorCode?: string;
  correlationId?: string;
  stack?: string;
  source: "compiler" | "server" | "proxy";
}): void {
  process.stderr.write(`__NOVA_DIAG__:${JSON.stringify(payload)}\n`);
}

function resolveInsideFrontend(urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }

  const stripped = decoded.replace(/^\/+/, "");
  if (!stripped || stripped.includes("\0") || stripped.includes("..")) {
    return null;
  }

  const candidate = path.resolve(frontendRoot, stripped);
  if (!candidate.startsWith(frontendRoot + path.sep)) {
    return null;
  }

  if (!existsSync(candidate)) {
    return null;
  }

  try {
    const stat = lstatSync(candidate);
    if (stat.isSymbolicLink() || stat.isDirectory()) {
      return null;
    }
    const real = realpathSync(candidate);
    if (!real.startsWith(workspaceRoot + path.sep)) {
      return null;
    }
    return real;
  } catch {
    return null;
  }
}

function buildPreviewBridgeScript(): string {
  const safeToken = JSON.stringify(runtimeToken);
  return `
<script data-nova-preview-bridge="true">
(function () {
  var TOKEN = ${safeToken};
  function postDiag(payload) {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage(
          Object.assign({ type: "nova:preview-diagnostic", token: TOKEN }, payload),
          "*"
        );
      }
    } catch (_) {}
  }

  window.addEventListener("error", function (event) {
    postDiag({
      severity: "error",
      category: "runtime",
      message: event.message || "Uncaught runtime error",
      filePath: event.filename || undefined,
      line: event.lineno || undefined,
      column: event.colno || undefined,
      stack: event.error && event.error.stack ? String(event.error.stack) : undefined
    });
  });

  window.addEventListener("unhandledrejection", function (event) {
    var reason = event.reason;
    var msg = reason && reason.message ? reason.message : String(reason || "Unhandled promise rejection");
    postDiag({
      severity: "error",
      category: "promise",
      message: msg,
      stack: reason && reason.stack ? String(reason.stack) : undefined
    });
  });

  var origError = console.error;
  console.error = function () {
    try {
      var text = Array.prototype.slice.call(arguments).map(function (a) {
        if (a instanceof Error) return a.message;
        if (typeof a === "object" && a !== null) {
          try { return JSON.stringify(a); } catch (_) { return String(a); }
        }
        return String(a);
      }).join(" ");
      postDiag({
        severity: "error",
        category: "runtime",
        message: text
      });
    } catch (_) {}
    return origError.apply(console, arguments);
  };

  // Match the white canvas of NOVA's standard web preview when the app
  // does not define its own background. OmniEmu's iframe is otherwise transparent.
  try {
    var ownsDefaultBackground = false;
    var backgroundObserver = null;
    var isTransparent = function (value) {
      return !value || value === "transparent" || value === "rgba(0, 0, 0, 0)";
    };
    var syncDefaultBackground = function () {
      var root = document.documentElement;
      var body = document.body;
      if (!root || !body) return;
      if (backgroundObserver) backgroundObserver.disconnect();
      try {
        if (ownsDefaultBackground) {
          root.style.removeProperty("background-color");
          ownsDefaultBackground = false;
        }
        var hs = window.getComputedStyle(root);
        var bs = window.getComputedStyle(body);
        if (!root.style.backgroundColor && !root.style.background &&
            isTransparent(hs.backgroundColor) && hs.backgroundImage === "none" &&
            isTransparent(bs.backgroundColor) && bs.backgroundImage === "none" &&
            hs.colorScheme.indexOf("dark") === -1) {
          root.style.setProperty("background-color", "#ffffff");
          ownsDefaultBackground = true;
        }
      } finally {
        if (backgroundObserver) {
          backgroundObserver.observe(document.documentElement, {
            subtree: true, childList: true, attributes: true,
            attributeFilter: ["class", "style"]
          });
        }
      }
    };
    var startDefaultBackground = function () {
      if (window.MutationObserver) {
        var scheduled = false;
        backgroundObserver = new MutationObserver(function (records) {
          var relevant = false;
          for (var i = 0; i < records.length; i++) {
            var t = records[i].target;
            if (t === document.documentElement || t === document.body ||
                (t.nodeName === "HEAD") || (t.nodeName === "STYLE") ||
                (t.parentNode && t.parentNode.nodeName === "HEAD")) {
              relevant = true;
              break;
            }
          }
          if (!relevant || scheduled) return;
          scheduled = true;
          window.requestAnimationFrame(function () {
            scheduled = false;
            syncDefaultBackground();
          });
        });
      }
      syncDefaultBackground();
    };
    if (document.body) startDefaultBackground();
    else document.addEventListener("DOMContentLoaded", startDefaultBackground);
    window.addEventListener("load", function () {
      if (document.body) syncDefaultBackground();
    });
  } catch (_) {}

  try {
    var es = new EventSource("/__nova_hmr");
    es.addEventListener("reload", function () {
      window.location.reload();
    });
  } catch (_) {}
})();
</script>
`;
}

function injectPreviewBridge(html: string): string {
  const bridge = buildPreviewBridgeScript() + buildVisualEditorBridgeScript(runtimeToken);
  if (/<\/body>/i.test(html)) {
    return html.replace(/<\/body>/i, `${bridge}</body>`);
  }
  return `${html}\n${bridge}`;
}

const cssInjectPlugin: esbuild.Plugin = {
  name: "nova-css-inject",
  setup(build) {
    build.onLoad({ filter: /\.css$/ }, (args) => {
      const cssText = readFileSync(args.path, "utf8");
      const contents = `
        (function() {
          var id = "nova-style-" + ${JSON.stringify(path.relative(workspaceRoot, args.path))};
          var existing = document.getElementById(id);
          if (existing) existing.remove();
          var style = document.createElement("style");
          style.id = id;
          style.textContent = ${JSON.stringify(cssText)};
          document.head.appendChild(style);
        })();
      `;
      return { contents, loader: "js" };
    });
  },
};

const sourceInstrumentPlugin: esbuild.Plugin = {
  name: "nova-source-instrument",
  setup(build) {
    build.onLoad({ filter: /\.(tsx|jsx)$/ }, (args) => {
      const normalizedArgsPath = path.resolve(args.path);
      // Only instrument project files inside workspaceRoot, never node_modules
      if (
        !normalizedArgsPath.startsWith(workspaceRoot + path.sep) ||
        normalizedArgsPath.includes(path.sep + "node_modules" + path.sep)
      ) {
        return null;
      }
      const raw = readFileSync(normalizedArgsPath, "utf8");
      const relPath = path.relative(workspaceRoot, normalizedArgsPath).replace(/\\/g, "/");
      const instrumented = instrumentSourceForPreview(relPath, raw);
      const loader = normalizedArgsPath.endsWith(".tsx") ? "tsx" : "jsx";
      return { contents: instrumented, loader };
    });
  },
};

async function bundleEntryModule(entryFile: string): Promise<string> {
  const nodePaths = [
    path.join(workspaceRoot, "node_modules"),
    nodeModulesPath,
  ].filter((p) => existsSync(p));

  const result = await esbuild.build({
    entryPoints: [entryFile],
    bundle: true,
    format: "esm",
    jsx: "automatic",
    platform: "browser",
    sourcemap: "inline",
    write: false,
    absWorkingDir: workspaceRoot,
    nodePaths,
    plugins: [sourceInstrumentPlugin, cssInjectPlugin],
    define: {
      "process.env.NODE_ENV": '"development"',
    },
  });

  const out = result.outputFiles?.[0];
  if (!out) {
    throw new Error("Bundler produced no output.");
  }
  return out.text;
}

function broadcastReload(): void {
  const payload = `event: reload\ndata: ${JSON.stringify({ timestamp: new Date().toISOString() })}\n\n`;
  for (const client of hmrClients) {
    if (!client.writableEnded) {
      client.write(payload);
    }
  }
}

async function proxyApiRequest(
  req: IncomingMessage,
  res: ServerResponse,
  parsedUrl: URL
): Promise<void> {
  const method = req.method ?? "GET";
  const route = parsedUrl.pathname;
  const correlationId =
    (typeof req.headers["x-correlation-id"] === "string"
      ? req.headers["x-correlation-id"]
      : null) ?? randomUUID();

  if (!backendTargetUrl) {
    emitStructuredDiagnostic({
      severity: "error",
      category: "proxy",
      serviceType: "proxy",
      message: `Backend service is not running for ${method} ${route}.`,
      method,
      route,
      errorCode: "BACKEND_UNAVAILABLE",
      correlationId,
      source: "proxy",
    });
    res.statusCode = 502;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("X-Correlation-Id", correlationId);
    res.end(
      JSON.stringify({
        error: "Backend service is not running.",
        code: "BACKEND_UNAVAILABLE",
        correlationId,
      })
    );
    return;
  }

  // Read request body with size limit
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > MAX_PROXY_BODY_BYTES) {
      res.statusCode = 413;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ error: "API request body exceeds 2 MB proxy limit." }));
      return;
    }
    chunks.push(buf);
  }
  const bodyBuf = Buffer.concat(chunks);

  const forwardHeaders: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(req.headers)) {
    const lower = k.toLowerCase();
    if (
      v === undefined ||
      lower === "host" ||
      lower === "connection" ||
      lower.startsWith("x-nova-")
    ) {
      continue;
    }
    forwardHeaders[lower] = v;
  }
  forwardHeaders["x-correlation-id"] = correlationId;
  if (bodyBuf.length > 0) {
    forwardHeaders["content-length"] = String(bodyBuf.length);
  }

  const target = backendTargetUrl;
  await new Promise<void>((resolve) => {
    const upstream = http.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: Number(target.port),
        method,
        path: `${parsedUrl.pathname}${parsedUrl.search}`,
        headers: forwardHeaders,
        timeout: 15_000,
      },
      (upstreamRes) => {
        const statusCode = upstreamRes.statusCode ?? 502;
        if (statusCode >= 500) {
          emitStructuredDiagnostic({
            severity: "error",
            category: "api",
            serviceType: "backend",
            message: `Backend returned HTTP ${statusCode} for ${method} ${route}.`,
            method,
            route,
            errorCode: `HTTP_${statusCode}`,
            correlationId,
            source: "proxy",
          });
        }
        const respHeaders: Record<string, string | string[]> = {};
        for (const [k, v] of Object.entries(upstreamRes.headers)) {
          if (v !== undefined) respHeaders[k] = v;
        }
        respHeaders["x-correlation-id"] = correlationId;
        res.writeHead(statusCode, respHeaders);
        upstreamRes.pipe(res);
        upstreamRes.on("end", () => resolve());
      }
    );

    upstream.on("timeout", () => {
      upstream.destroy(new Error("Backend request timed out after 15s."));
    });

    upstream.on("error", (err) => {
      emitStructuredDiagnostic({
        severity: "error",
        category: "proxy",
        serviceType: "proxy",
        message: `Proxy failed forwarding ${method} ${route}: ${err.message}`,
        method,
        route,
        errorCode: "PROXY_UPSTREAM_ERROR",
        correlationId,
        source: "proxy",
      });
      if (!res.writableEnded) {
        res.statusCode = 502;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("X-Correlation-Id", correlationId);
        res.end(
          JSON.stringify({
            error: `Failed to reach backend service: ${err.message}`,
            code: "PROXY_UPSTREAM_ERROR",
            correlationId,
          })
        );
      }
      resolve();
    });

    if (bodyBuf.length > 0) {
      upstream.write(bodyBuf);
    }
    upstream.end();
  });
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  const parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
  const pathname = parsedUrl.pathname;

  res.setHeader("Cache-Control", "no-store");

  if (req.method === "GET" && pathname === "/__nova_health") {
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(
      JSON.stringify({
        status: "ok",
        adapterId,
        proxyConfigured: backendTargetUrl !== null,
      })
    );
    return;
  }

  if (req.method === "GET" && pathname === "/__nova_hmr") {
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();
    res.write(`event: connected\ndata: {}\n\n`);
    hmrClients.add(res);
    req.on("close", () => {
      hmrClients.delete(res);
    });
    return;
  }

  if (req.method === "POST" && pathname === "/__nova_reload") {
    const authHeader = req.headers["x-nova-runtime-token"];
    if (!runtimeToken || authHeader !== runtimeToken) {
      res.statusCode = 403;
      res.end("Forbidden");
      return;
    }
    broadcastReload();
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ reloaded: true, clients: hmrClients.size }));
    return;
  }

  // Internal token-authenticated endpoint to update proxied backend URL on independent backend restart
  if (req.method === "POST" && pathname === "/__nova_internal__/set-backend") {
    const authHeader = req.headers["x-nova-runtime-token"];
    if (!runtimeToken || authHeader !== runtimeToken) {
      res.statusCode = 403;
      res.end("Forbidden");
      return;
    }
    const chunks: Buffer[] = [];
    for await (const c of req) {
      chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    }
    try {
      const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        backendUrl?: string | null;
      };
      if (parsed.backendUrl === null || parsed.backendUrl === "") {
        backendTargetUrl = null;
      } else {
        const nextTarget = parseLoopbackBackendUrl(parsed.backendUrl);
        if (!nextTarget) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: "Invalid loopback backendUrl." }));
          return;
        }
        backendTargetUrl = nextTarget;
      }
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ ok: true, proxyConfigured: backendTargetUrl !== null }));
    } catch {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: "Invalid JSON." }));
    }
    return;
  }

  // Unified full-stack API reverse proxy (/api and /api/*)
  if (pathname === "/api" || pathname.startsWith("/api/")) {
    await proxyApiRequest(req, res, parsedUrl);
    return;
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    res.statusCode = 405;
    res.end("Method Not Allowed");
    return;
  }

  // Serve index.html for root
  if (pathname === "/" || pathname === "/index.html") {
    const indexPath = resolveInsideFrontend("index.html");
    if (!indexPath) {
      res.statusCode = 404;
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.end("Missing index.html in project workspace.");
      return;
    }
    const relIndexPath = path.relative(workspaceRoot, indexPath).replace(/\\/g, "/");
    const html = instrumentSourceForPreview(relIndexPath, readFileSync(indexPath, "utf8"));
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(injectPreviewBridge(html));
    return;
  }

  const resolved = resolveInsideFrontend(pathname);
  if (!resolved) {
    if (!path.extname(pathname)) {
      const indexPath = resolveInsideFrontend("index.html");
      if (indexPath) {
        const relIndexPath = path.relative(workspaceRoot, indexPath).replace(/\\/g, "/");
        const html = instrumentSourceForPreview(relIndexPath, readFileSync(indexPath, "utf8"));
        res.statusCode = 200;
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.end(injectPreviewBridge(html));
        return;
      }
    }
    res.statusCode = 404;
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.end(`Not Found: ${pathname}`);
    return;
  }

  const ext = path.extname(resolved).toLowerCase();

  if (
    (adapterId === "vite-react" || adapterId === "fullstack-react-node") &&
    (ext === ".tsx" || ext === ".ts" || ext === ".jsx" || ext === ".js" || ext === ".mjs")
  ) {
    try {
      const bundled = await bundleEntryModule(resolved);
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/javascript; charset=utf-8");
      res.end(bundled);
      return;
    } catch (err) {
      const buildErr = err as {
        errors?: Array<{
          text: string;
          location?: { file?: string; line?: number; column?: number } | null;
        }>;
        message?: string;
      };

      const first = buildErr.errors?.[0];
      const relFile = first?.location?.file
        ? path.relative(workspaceRoot, path.resolve(workspaceRoot, first.location.file))
        : path.relative(workspaceRoot, resolved);
      const message = first?.text ?? buildErr.message ?? "Compilation failed.";

      emitStructuredDiagnostic({
        severity: "error",
        category: ext === ".ts" || ext === ".tsx" ? "typescript" : "build",
        serviceType: "frontend",
        message,
        filePath: relFile.replace(/\\/g, "/"),
        line: first?.location?.line,
        column: first?.location?.column,
        source: "compiler",
      });

      res.statusCode = 200;
      res.setHeader("Content-Type", "application/javascript; charset=utf-8");
      const escapedMsg = JSON.stringify(`[NOVA Build Error] ${relFile}: ${message}`);
      res.end(
        `console.error(${escapedMsg}); document.body.innerHTML = '<pre style="margin:16px;padding:16px;background:#1e1b2e;color:#fda4af;border:1px solid #881337;border-radius:8px;font-family:monospace;white-space:pre-wrap;">' + ${escapedMsg}.replace(/</g, "&lt;") + '</pre>';`
      );
      return;
    }
  }

  const content = readFileSync(resolved);
  res.statusCode = 200;
  res.setHeader("Content-Type", MIME_TYPES[ext] ?? "application/octet-stream");
  res.end(content);
}

const server = createServer((req, res) => {
  void handleRequest(req, res).catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    emitStructuredDiagnostic({
      severity: "error",
      category: "server",
      serviceType: "frontend",
      message: msg,
      source: "server",
    });
    if (!res.writableEnded) {
      res.statusCode = 500;
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.end("Internal preview server error.");
    }
  });
});

server.on("error", (err: NodeJS.ErrnoException) => {
  const code = err.code ?? "SERVER_ERROR";
  process.stderr.write(
    `__NOVA_BOOT_ERROR__:${JSON.stringify({ code, message: err.message })}\n`
  );
  process.exit(1);
});

server.listen(requestedPort, "127.0.0.1", () => {
  const addr = server.address();
  const actualPort =
    addr && typeof addr === "object" ? addr.port : requestedPort;
  process.stdout.write(
    `__NOVA_READY__:${JSON.stringify({ port: actualPort, pid: process.pid })}\n`
  );
});

function shutdown(): void {
  for (const client of hmrClients) {
    try {
      client.end();
    } catch {
      // ignore
    }
  }
  hmrClients.clear();
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 500).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
