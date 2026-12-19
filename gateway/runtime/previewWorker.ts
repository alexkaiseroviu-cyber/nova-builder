import {
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import path from "node:path";
import * as esbuild from "esbuild";

const workspaceRootRaw = process.env.NOVA_RUNTIME_WORKSPACE;
const requestedPort = Number(process.env.NOVA_RUNTIME_PORT ?? "0");
const runtimeToken = process.env.NOVA_RUNTIME_TOKEN ?? "";
const adapterId = process.env.NOVA_RUNTIME_ADAPTER ?? "vite-react";
const resolveRoot = process.env.NOVA_RUNTIME_RESOLVE_ROOT ?? process.cwd();

if (!workspaceRootRaw || !existsSync(workspaceRootRaw)) {
  console.error("[NOVA Runtime Worker] Missing or invalid NOVA_RUNTIME_WORKSPACE.");
  process.exit(1);
}

const workspaceRoot = realpathSync(workspaceRootRaw);
const nodeModulesPath = path.join(resolveRoot, "node_modules");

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
  filePath?: string;
  line?: number;
  column?: number;
  stack?: string;
  source: "compiler" | "server";
}): void {
  process.stderr.write(`__NOVA_DIAG__:${JSON.stringify(payload)}\n`);
}

function resolveInsideWorkspace(urlPath: string): string | null {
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

  const candidate = path.resolve(workspaceRoot, stripped);
  if (!candidate.startsWith(workspaceRoot + path.sep)) {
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
  const bridge = buildPreviewBridgeScript();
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

async function bundleEntryModule(entryFile: string): Promise<string> {
  const result = await esbuild.build({
    entryPoints: [entryFile],
    bundle: true,
    format: "esm",
    jsx: "automatic",
    platform: "browser",
    sourcemap: "inline",
    write: false,
    absWorkingDir: workspaceRoot,
    nodePaths: existsSync(nodeModulesPath) ? [nodeModulesPath] : [],
    plugins: [cssInjectPlugin],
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
    res.end(JSON.stringify({ status: "ok", adapterId }));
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

  if (req.method !== "GET" && req.method !== "HEAD") {
    res.statusCode = 405;
    res.end("Method Not Allowed");
    return;
  }

  // Serve index.html for root
  if (pathname === "/" || pathname === "/index.html") {
    const indexPath = resolveInsideWorkspace("index.html");
    if (!indexPath) {
      res.statusCode = 404;
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.end("Missing index.html in project workspace.");
      return;
    }
    const html = readFileSync(indexPath, "utf8");
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(injectPreviewBridge(html));
    return;
  }

  const resolved = resolveInsideWorkspace(pathname);
  if (!resolved) {
    // SPA fallback for extensionless client-side routes
    if (!path.extname(pathname)) {
      const indexPath = resolveInsideWorkspace("index.html");
      if (indexPath) {
        const html = readFileSync(indexPath, "utf8");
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
    adapterId === "vite-react" &&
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
