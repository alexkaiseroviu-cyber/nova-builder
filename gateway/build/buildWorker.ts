import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

interface BuildWorkerPayload {
  projectRoot: string;
  artifactDir: string;
  target: "frontend" | "backend" | "fullstack";
  runtimeKind: string;
  frontendRoot?: string;
  frontendEntry?: string;
  backendEntry?: string;
  minify: boolean;
  sourcemap: boolean;
  nodeEnv: "production" | "staging";
  publicEnv: Record<string, string>;
}

const require = createRequire(import.meta.url);
// Resolve esbuild from NOVA BUILDER's node_modules (available via vite/tsx)
const esbuild = require("esbuild") as typeof import("esbuild");

function emit(event: Record<string, unknown>): void {
  process.stdout.write(`__NOVA_BUILD_EVENT__${JSON.stringify(event)}\n`);
}

function copyStaticAssets(srcDir: string, destDir: string): void {
  if (!existsSync(srcDir)) return;
  mkdirSync(destDir, { recursive: true });
  for (const entry of readdirSync(srcDir)) {
    if (
      entry === "node_modules" ||
      entry === ".git" ||
      entry === ".nova-data" ||
      entry.startsWith(".env")
    ) {
      continue;
    }
    const srcPath = path.join(srcDir, entry);
    const destPath = path.join(destDir, entry);
    const st = statSync(srcPath);
    if (st.isDirectory()) {
      copyStaticAssets(srcPath, destPath);
    } else if (st.isFile()) {
      copyFileSync(srcPath, destPath);
    }
  }
}

async function buildFrontend(payload: BuildWorkerPayload): Promise<void> {
  const outDir = path.join(payload.artifactDir, "frontend");
  mkdirSync(outDir, { recursive: true });

  const frontendDir = payload.frontendRoot
    ? path.resolve(payload.projectRoot, payload.frontendRoot)
    : payload.projectRoot;
  const htmlPath = path.join(frontendDir, "index.html");

  if (!existsSync(htmlPath)) {
    throw new Error(`Missing frontend index.html at ${path.relative(payload.projectRoot, htmlPath)}`);
  }

  let html = readFileSync(htmlPath, "utf8");

  // Static-web mode: copy static HTML/CSS/JS assets directly
  if (payload.runtimeKind === "static-web" || !payload.frontendEntry) {
    emit({ type: "log", level: "info", message: "Packaging static web frontend assets..." });
    copyStaticAssets(frontendDir, outDir);
    emit({ type: "log", level: "info", message: "Static frontend build complete." });
    return;
  }

  const entryAbs = path.resolve(payload.projectRoot, payload.frontendEntry);
  if (!existsSync(entryAbs)) {
    throw new Error(`Frontend entry point not found: ${payload.frontendEntry}`);
  }

  emit({
    type: "log",
    level: "info",
    message: `Bundling frontend entry ${payload.frontendEntry} with esbuild (minify=${payload.minify})...`,
  });

  const define: Record<string, string> = {
    "process.env.NODE_ENV": JSON.stringify(payload.nodeEnv),
  };
  for (const [key, val] of Object.entries(payload.publicEnv)) {
    if (key.startsWith("VITE_") || key.startsWith("PUBLIC_")) {
      define[`import.meta.env.${key}`] = JSON.stringify(val);
    }
  }

  const assetsDir = path.join(outDir, "assets");
  mkdirSync(assetsDir, { recursive: true });

  const result = await esbuild.build({
    entryPoints: [entryAbs],
    bundle: true,
    minify: payload.minify,
    sourcemap: payload.sourcemap,
    format: "esm",
    platform: "browser",
    target: ["es2020"],
    jsx: "automatic",
    outdir: assetsDir,
    entryNames: "app",
    define,
    nodePaths: [
      path.join(payload.projectRoot, "node_modules"),
      path.resolve(process.cwd(), "node_modules"),
    ],
    metafile: true,
    logLevel: "silent",
  });

  for (const warning of result.warnings) {
    emit({
      type: "diagnostic",
      severity: "warning",
      source: "compiler",
      message: warning.text,
      filePath: warning.location?.file
        ? path.relative(payload.projectRoot, warning.location.file)
        : undefined,
      line: warning.location?.line,
      column: warning.location?.column,
    });
  }

  // Rewrite script src in index.html to point to ./assets/app.js (+ app.css if emitted)
  const hasCss = existsSync(path.join(assetsDir, "app.css"));
  html = html.replace(
    /<script[^>]*type=["']module["'][^>]*src=["'][^"']+["'][^>]*><\/script>/i,
    `<script type="module" src="./assets/app.js"></script>`
  );
  if (hasCss && !html.includes("./assets/app.css")) {
    html = html.replace(
      /<\/head>/i,
      `  <link rel="stylesheet" href="./assets/app.css" />\n  </head>`
    );
  }
  writeFileSync(path.join(outDir, "index.html"), html, "utf8");

  const publicDir = path.join(frontendDir, "public");
  if (existsSync(publicDir)) {
    copyStaticAssets(publicDir, outDir);
  }

  emit({ type: "log", level: "info", message: "Frontend production bundle succeeded." });
}

async function buildBackend(payload: BuildWorkerPayload): Promise<void> {
  if (!payload.backendEntry) {
    throw new Error("No backend entry point detected for backend production build.");
  }
  const entryAbs = path.resolve(payload.projectRoot, payload.backendEntry);
  if (!existsSync(entryAbs)) {
    throw new Error(`Backend entry point not found: ${payload.backendEntry}`);
  }

  const outDir = path.join(payload.artifactDir, "backend");
  mkdirSync(outDir, { recursive: true });
  const outfile = path.join(outDir, "server.mjs");

  emit({
    type: "log",
    level: "info",
    message: `Compiling backend entry ${payload.backendEntry} to ESM server.mjs...`,
  });

  const result = await esbuild.build({
    entryPoints: [entryAbs],
    bundle: true,
    minify: payload.minify,
    sourcemap: payload.sourcemap,
    format: "esm",
    platform: "node",
    target: ["node22"],
    packages: "external",
    outfile,
    logLevel: "silent",
  });

  for (const warning of result.warnings) {
    emit({
      type: "diagnostic",
      severity: "warning",
      source: "compiler",
      message: warning.text,
      filePath: warning.location?.file
        ? path.relative(payload.projectRoot, warning.location.file)
        : undefined,
      line: warning.location?.line,
      column: warning.location?.column,
    });
  }

  emit({ type: "log", level: "info", message: "Backend production build succeeded." });
}

async function main(): Promise<void> {
  const rawPayload = process.env.NOVA_RUNTIME_BUILD_PAYLOAD;
  if (!rawPayload) {
    throw new Error("Missing NOVA_RUNTIME_BUILD_PAYLOAD.");
  }
  const payload = JSON.parse(rawPayload) as BuildWorkerPayload;

  if (payload.target === "frontend" || payload.target === "fullstack") {
    await buildFrontend(payload);
  }
  if (payload.target === "backend" || payload.target === "fullstack") {
    await buildBackend(payload);
  }
  emit({ type: "done", ok: true });
}

main().catch((err: unknown) => {
  const buildErr = err as {
    message?: string;
    errors?: Array<{
      text: string;
      location?: { file?: string; line?: number; column?: number } | null;
    }>;
  };
  const projectRoot = (() => {
    try {
      const p = JSON.parse(process.env.NOVA_RUNTIME_BUILD_PAYLOAD || "{}") as {
        projectRoot?: string;
      };
      return p.projectRoot || "";
    } catch {
      return "";
    }
  })();

  if (Array.isArray(buildErr?.errors) && buildErr.errors.length > 0) {
    for (const item of buildErr.errors) {
      emit({
        type: "diagnostic",
        severity: "error",
        source: "compiler",
        message: item.text,
        filePath:
          item.location?.file && projectRoot
            ? path.relative(projectRoot, item.location.file)
            : item.location?.file,
        line: item.location?.line,
        column: item.location?.column,
      });
    }
  } else {
    emit({
      type: "diagnostic",
      severity: "error",
      source: "build",
      message: buildErr?.message ?? String(err),
    });
  }
  emit({
    type: "done",
    ok: false,
    error: buildErr?.message ?? String(err),
  });
  process.exit(1);
});
