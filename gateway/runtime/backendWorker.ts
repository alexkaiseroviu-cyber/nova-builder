import { existsSync, mkdirSync, realpathSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const workspaceRootRaw = process.env.NOVA_RUNTIME_WORKSPACE;
const backendEntryRel = process.env.NOVA_RUNTIME_BACKEND_ENTRY;
const requestedPort = Number(process.env.NOVA_RUNTIME_PORT ?? process.env.PORT ?? "0");
const resolveRoot = process.env.NOVA_RUNTIME_RESOLVE_ROOT ?? process.cwd();

if (!workspaceRootRaw || !existsSync(workspaceRootRaw)) {
  process.stderr.write(
    `__NOVA_BOOT_ERROR__:${JSON.stringify({ code: "INVALID_WORKSPACE", message: "Missing or invalid NOVA_RUNTIME_WORKSPACE." })}\n`
  );
  process.exit(1);
}

if (!backendEntryRel) {
  process.stderr.write(
    `__NOVA_BOOT_ERROR__:${JSON.stringify({ code: "MISSING_ENTRY", message: "Missing NOVA_RUNTIME_BACKEND_ENTRY." })}\n`
  );
  process.exit(1);
}

const workspaceRoot = realpathSync(workspaceRootRaw);
const entryAbs = path.resolve(workspaceRoot, backendEntryRel);
if (!entryAbs.startsWith(workspaceRoot + path.sep) || !existsSync(entryAbs)) {
  process.stderr.write(
    `__NOVA_BOOT_ERROR__:${JSON.stringify({ code: "MISSING_ENTRY", message: `Backend entry "${backendEntryRel}" not found inside workspace.` })}\n`
  );
  process.exit(1);
}

function emitDiagnostic(payload: {
  severity: "error" | "warning" | "info";
  category: string;
  message: string;
  filePath?: string;
  line?: number;
  column?: number;
  stack?: string;
  source: "compiler" | "backend" | "database";
}): void {
  process.stderr.write(`__NOVA_DIAG__:${JSON.stringify({ serviceType: "backend", ...payload })}\n`);
}

function allocateLoopbackPort(preferredPort: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on("error", (err) => reject(err));
    probe.listen(preferredPort, "127.0.0.1", () => {
      const addr = probe.address();
      const port = addr && typeof addr === "object" ? addr.port : preferredPort;
      probe.close((closeErr) => {
        if (closeErr) reject(closeErr);
        else resolve(port);
      });
    });
  });
}

function probeBackendListening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get(
      {
        host: "127.0.0.1",
        port,
        path: "/api/health",
        timeout: 400,
      },
      (res) => {
        res.resume();
        resolve(true);
      }
    );
    req.on("error", () => resolve(false));
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
  });
}

process.on("uncaughtException", (err) => {
  emitDiagnostic({
    severity: "error",
    category: "runtime",
    message: err instanceof Error ? err.message : String(err),
    stack: err instanceof Error ? err.stack : undefined,
    source: "backend",
  });
  process.exit(1);
});

process.on("unhandledRejection", (reason) => {
  const err = reason instanceof Error ? reason : new Error(String(reason));
  emitDiagnostic({
    severity: "error",
    category: "promise",
    message: err.message,
    stack: err.stack,
    source: "backend",
  });
});

async function boot(): Promise<void> {
  // 1. Allocate/verify loopback port before importing user backend
  let boundPort: number;
  try {
    boundPort = await allocateLoopbackPort(requestedPort);
  } catch (err) {
    const nodeErr = err as NodeJS.ErrnoException;
    process.stderr.write(
      `__NOVA_BOOT_ERROR__:${JSON.stringify({ code: nodeErr.code ?? "EADDRINUSE", message: nodeErr.message })}\n`
    );
    process.exit(1);
  }

  process.env.HOST = "127.0.0.1";
  process.env.PORT = String(boundPort);
  process.chdir(workspaceRoot);

  // 2. Compile TypeScript backend to isolated bundle inside workspace
  const novaDataDir = path.join(workspaceRoot, ".nova-data");
  mkdirSync(novaDataDir, { recursive: true });
  const bundleOut = path.join(novaDataDir, "backend-bundle.mjs");

  const nodePaths = [
    path.join(workspaceRoot, "node_modules"),
    path.join(resolveRoot, "node_modules"),
  ].filter((p) => existsSync(p));

  try {
    await esbuild.build({
      entryPoints: [entryAbs],
      outfile: bundleOut,
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node22",
      packages: "external",
      sourcemap: "inline",
      absWorkingDir: workspaceRoot,
      nodePaths,
    });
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
      ? path
          .relative(workspaceRoot, path.resolve(workspaceRoot, first.location.file))
          .replace(/\\/g, "/")
      : backendEntryRel;
    const msg = first?.text ?? buildErr.message ?? "Backend TypeScript compilation failed.";
    emitDiagnostic({
      severity: "error",
      category: "typescript",
      message: msg,
      filePath: relFile,
      line: first?.location?.line,
      column: first?.location?.column,
      source: "compiler",
    });
    process.stderr.write(
      `__NOVA_BOOT_ERROR__:${JSON.stringify({ code: "COMPILE_ERROR", message: msg })}\n`
    );
    process.exit(1);
  }

  // 3. Execute compiled backend module
  try {
    await import(`${pathToFileURL(bundleOut).href}?t=${Date.now()}`);
  } catch (err) {
    const e = err instanceof Error ? err : new Error(String(err));
    emitDiagnostic({
      severity: "error",
      category: "server",
      message: e.message,
      filePath: backendEntryRel,
      stack: e.stack,
      source: "backend",
    });
    process.stderr.write(
      `__NOVA_BOOT_ERROR__:${JSON.stringify({ code: "STARTUP_ERROR", message: e.message })}\n`
    );
    process.exit(1);
  }

  // 4. Wait until HTTP server is actually listening on 127.0.0.1:<boundPort>
  const deadline = Date.now() + 10_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (await probeBackendListening(boundPort)) {
      ready = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 80));
  }

  if (!ready) {
    const msg = `Backend entry "${backendEntryRel}" did not start listening on http://127.0.0.1:${boundPort} within 10s.`;
    emitDiagnostic({
      severity: "error",
      category: "server",
      message: msg,
      filePath: backendEntryRel,
      source: "backend",
    });
    process.stderr.write(
      `__NOVA_BOOT_ERROR__:${JSON.stringify({ code: "STARTUP_TIMEOUT", message: msg })}\n`
    );
    process.exit(1);
  }

  process.stdout.write(
    `__NOVA_READY__:${JSON.stringify({ port: boundPort, pid: process.pid })}\n`
  );
}

process.on("SIGINT", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));

void boot();
