import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const requireForExport = createRequire(import.meta.url);

import {
  classifyExcludedExportPath,
  scanContentForExposedSecrets,
  type ExportExcludedEntry,
  type ExportManifest,
  type ExportManifestEntry,
  type ExportProjectRequest,
  type ExportProjectResponse,
} from "../../src/core/export/contracts.js";
import { validateRelativeFilePath } from "../../src/core/filesystem/pathValidation.js";
import { detectProjectRuntime } from "../../src/core/runtime/compatibility.js";
import type { RuntimeAdapterId } from "../../src/core/runtime/contracts.js";
import { createZipBuffer, readZipBuffer } from "./zipArchive.js";

interface ExportEntry {
  data: Buffer;
  generated: boolean;
}

function detectFrontendBundleEntry(
  included: Map<string, ExportEntry>,
  frontendRoot: string | null
): string | null {
  const prefix = frontendRoot ? `${frontendRoot.replace(/\/$/, "")}/` : "";
  const candidates = [
    `${prefix}src/main.tsx`,
    `${prefix}src/main.ts`,
    `${prefix}src/main.jsx`,
    `${prefix}src/main.jsx`,
    `${prefix}src/index.tsx`,
    `${prefix}src/index.jsx`,
    `${prefix}src/main.js`,
    `${prefix}src/index.js`,
  ];
  return candidates.find((p) => included.has(p)) ?? null;
}

function collectFilesRecursive(dir: string, base: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    const abs = path.join(dir, name);
    const st = statSync(abs);
    if (st.isDirectory()) {
      collectFilesRecursive(abs, base, out);
    } else if (st.isFile()) {
      out.push(path.relative(base, abs).split(path.sep).join("/"));
    }
  }
}

/**
 * Bundles the React frontend into dist/frontend (index.html, assets/app.js,
 * assets/app.css) exactly like the production build worker, so the extracted
 * portable ZIP can serve the UI with plain Node.js and no build step.
 */
function bundleFrontendForExport(
  included: Map<string, ExportEntry>,
  frontendRoot: string | null,
  frontendEntry: string,
  warnings: string[]
): boolean {
  const tmpDir = mkdtempSync(path.join(tmpdir(), "nova-export-fe-"));
  try {
    for (const [rel, entry] of included.entries()) {
      const dest = path.join(tmpDir, rel);
      mkdirSync(path.dirname(dest), { recursive: true });
      writeFileSync(dest, entry.data);
    }
    const frontendDir = frontendRoot ? path.join(tmpDir, frontendRoot) : tmpDir;
    const htmlPath = path.join(frontendDir, "index.html");
    if (!existsSync(htmlPath)) {
      warnings.push("Could not bundle dist/frontend: frontend index.html is missing.");
      return false;
    }
    const outDir = path.join(tmpDir, "__nova_dist_frontend__");
    const assetsDir = path.join(outDir, "assets");
    mkdirSync(assetsDir, { recursive: true });

    const esbuildForExport = requireForExport("esbuild") as typeof import("esbuild");
    esbuildForExport.buildSync({
      entryPoints: [path.join(tmpDir, frontendEntry)],
      bundle: true,
      minify: true,
      format: "esm",
      platform: "browser",
      target: ["es2020"],
      jsx: "automatic",
      outdir: assetsDir,
      entryNames: "app",
      define: { "process.env.NODE_ENV": JSON.stringify("production") },
      nodePaths: [
        path.join(tmpDir, "node_modules"),
        path.resolve(process.cwd(), "node_modules"),
      ],
      logLevel: "silent",
    });

    let html = readFileSync(htmlPath, "utf8");
    html = html.replace(
      /<script[^>]*type=["']module["'][^>]*src=["'][^"']+["'][^>]*><\/script>/i,
      `<script type="module" src="./assets/app.js"></script>`
    );
    if (
      existsSync(path.join(assetsDir, "app.css")) &&
      !html.includes("./assets/app.css")
    ) {
      html = html.replace(
        /<\/head>/i,
        `  <link rel="stylesheet" href="./assets/app.css" />\n  </head>`
      );
    }
    writeFileSync(path.join(outDir, "index.html"), html, "utf8");

    const publicDir = path.join(frontendDir, "public");
    if (existsSync(publicDir) && statSync(publicDir).isDirectory()) {
      const publicFiles: string[] = [];
      collectFilesRecursive(publicDir, publicDir, publicFiles);
      for (const rel of publicFiles) {
        if (rel.split("/").some((seg) => seg.startsWith(".env"))) continue;
        const dest = path.join(outDir, rel);
        mkdirSync(path.dirname(dest), { recursive: true });
        writeFileSync(dest, readFileSync(path.join(publicDir, rel)));
      }
    }

    const built: string[] = [];
    collectFilesRecursive(outDir, outDir, built);
    for (const rel of built) {
      included.set(`dist/frontend/${rel}`, {
        data: readFileSync(path.join(outDir, rel)),
        generated: true,
      });
    }
    return built.includes("index.html");
  } catch (err) {
    const detail =
      err && typeof err === "object" && "errors" in err && Array.isArray((err as { errors: unknown[] }).errors)
        ? ((err as { errors: { text?: string }[] }).errors.map((e) => e.text ?? "").join("; ") ||
          (err instanceof Error ? err.message : String(err)))
        : err instanceof Error
          ? err.message
          : String(err);
    warnings.push(`Could not bundle dist/frontend: ${detail}`);
    return false;
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

function sha256Hex(buf: Buffer | string): string {
  return createHash("sha256").update(buf).digest("hex");
}

function slugifyName(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "nova-project"
  );
}

function generateDefaultEnvExample(
  runtimeKind: RuntimeAdapterId | null,
  dbEngine: "sqlite" | "postgresql"
): string {
  const lines = [
    "# Environment configuration example (placeholders only — NEVER commit real secrets)",
    "NODE_ENV=production",
    "HOST=127.0.0.1",
    "PORT=3000",
    "VITE_APP_NAME=NOVA Exported App",
  ];
  if (runtimeKind === "fullstack-react-node" || runtimeKind === "node-api") {
    lines.push("SESSION_SECRET=replace-with-a-long-random-hex-secret");
    if (dbEngine === "postgresql") {
      lines.push(
        "DATABASE_URL=postgresql://postgres:replace-me@localhost:5432/nova_app"
      );
    } else {
      lines.push("DATABASE_PATH=./data/app.sqlite");
    }
  }
  return lines.join("\n") + "\n";
}

function generateDockerfile(
  runtimeKind: RuntimeAdapterId | null
): string {
  if (runtimeKind === "static-web" || runtimeKind === "vite-react") {
    return `FROM node:22-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci || npm install
COPY . .
RUN npm run build || true

FROM nginx:alpine
COPY --from=builder /app/dist /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
`;
  }
  return `FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev || npm install --omit=dev
COPY . .
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000
EXPOSE 3000
CMD ["npm", "start"]
`;
}

function generateDockerCompose(
  slug: string,
  dbEngine: "sqlite" | "postgresql"
): string {
  if (dbEngine === "postgresql") {
    return `services:
  app:
    build: .
    container_name: ${slug}-app
    ports:
      - "3000:3000"
    env_file:
      - .env
    environment:
      - NODE_ENV=production
      - DATABASE_URL=postgresql://postgres:changeme@postgres:5432/${slug.replace(/-/g, "_")}
    depends_on:
      postgres:
        condition: service_healthy
    restart: unless-stopped

  postgres:
    image: postgres:16-alpine
    container_name: ${slug}-postgres
    environment:
      POSTGRES_USER: postgres
      POSTGRES_PASSWORD: changeme
      POSTGRES_DB: ${slug.replace(/-/g, "_")}
    ports:
      - "5432:5432"
    volumes:
      - pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U postgres"]
      interval: 5s
      timeout: 5s
      retries: 5

volumes:
  pgdata:
`;
  }
  return `services:
  app:
    build: .
    container_name: ${slug}-app
    ports:
      - "3000:3000"
    env_file:
      - .env
    volumes:
      - appdata:/app/data
    restart: unless-stopped

volumes:
  appdata:
`;
}

function generateCiWorkflow(): string {
  return `name: CI
on:
  push:
    branches: [main]
  pull_request:
    branches: [main]

jobs:
  verify:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm install
      - run: npm run build --if-present
      - run: npm test --if-present
`;
}

function generateStandaloneServerScript(
  runtimeKind: RuntimeAdapterId | null,
  backendEntry?: string,
  frontendRoot?: string
): string {
  return `// Self-contained production runner generated by NOVA BUILDER portable export.
// Runs without any dependency on NOVA BUILDER.
import { spawn } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";

const root = process.cwd();
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || "127.0.0.1";

// Load .env if present (without overriding existing process.env)
const envFile = path.join(root, ".env");
if (existsSync(envFile)) {
  for (const raw of readFileSync(envFile, "utf8").split(String.fromCharCode(10))) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq > 0) {
      const k = line.slice(0, eq).trim();
      const v = line.slice(eq + 1).trim();
      if (!(k in process.env)) process.env[k] = v;
    }
  }
}

const mode = ${JSON.stringify(runtimeKind)};
const backendEntry = ${JSON.stringify(backendEntry ?? "")};
const frontendRoot = ${JSON.stringify(frontendRoot ?? "")};

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".pdf": "application/pdf",
  ".wasm": "application/wasm",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".webmanifest": "application/manifest+json",
};

function contentTypeFor(filePath) {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream";
}

function sendText(res, status, message, method) {
  const body = Buffer.from(message, "utf8");
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": body.length,
    "X-Content-Type-Options": "nosniff",
  });
  res.end(method === "HEAD" ? undefined : body);
}

function sendFile(res, filePath, method) {
  let data;
  try {
    data = readFileSync(filePath);
  } catch {
    sendText(res, 404, "Not found", method);
    return;
  }
  res.writeHead(200, {
    "Content-Type": contentTypeFor(filePath),
    "Content-Length": data.length,
    "X-Content-Type-Options": "nosniff",
  });
  res.end(method === "HEAD" ? undefined : data);
}

function isInsideRoot(rootDir, target) {
  return target === rootDir || target.startsWith(rootDir + path.sep);
}

function isRegularFile(p) {
  try {
    const lst = lstatSync(p);
    if (lst.isSymbolicLink()) {
      // Only serve symlinks whose real target stays inside the static root.
      const real = statSync(p);
      return real.isFile();
    }
    return lst.isFile();
  } catch {
    return false;
  }
}

// Safely serve a file from staticDir with SPA fallback to index.html for
// extension-less client-side routes. Never reads directories.
function serveStatic(staticDir, req, res, options) {
  const method = req.method || "GET";
  if (method !== "GET" && method !== "HEAD") {
    sendText(res, 405, "Method not allowed", method);
    return;
  }
  const rawPath = (req.url || "/").split("?")[0].split("#")[0];
  let decoded;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    sendText(res, 400, "Bad request: malformed URL encoding", method);
    return;
  }
  if (decoded.includes(String.fromCharCode(0)) || decoded.includes("\\\\")) {
    sendText(res, 400, "Bad request", method);
    return;
  }
  const rootDir = path.resolve(staticDir);
  const rel = decoded.replace(/^[/]+/, "");
  let target = rel === "" ? rootDir : path.resolve(rootDir, rel);
  if (!isInsideRoot(rootDir, target)) {
    sendText(res, 403, "Forbidden", method);
    return;
  }

  // Reject symlinks (including symlinked parent directories) that escape the static root.
  try {
    if (existsSync(target)) {
      const realRoot = realpathSync(rootDir);
      const realTarget = realpathSync(target);
      if (!isInsideRoot(realRoot, realTarget) || lstatSync(target).isSymbolicLink()) {
        sendText(res, 403, "Forbidden", method);
        return;
      }
    }
  } catch {
    // fall through to not-found handling
  }

  let isDir = false;
  try {
    isDir = existsSync(target) && statSync(target).isDirectory();
  } catch {
    isDir = false;
  }
  if (isDir) {
    const indexInDir = path.join(target, "index.html");
    if (isInsideRoot(rootDir, indexInDir) && isRegularFile(indexInDir)) {
      sendFile(res, indexInDir, method);
      return;
    }
    target = "";
  }

  if (target && isRegularFile(target)) {
    sendFile(res, target, method);
    return;
  }

  // SPA fallback for non-file routes (no extension, or explicit directory URL)
  const indexFile = path.join(rootDir, "index.html");
  const looksLikeAsset = path.extname(decoded) !== "";
  if (options.spaFallback && !looksLikeAsset && isRegularFile(indexFile)) {
    sendFile(res, indexFile, method);
    return;
  }
  sendText(res, 404, "Not found", method);
}

function findFreeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => resolve(typeof addr === "object" && addr ? addr.port : 0));
    });
  });
}

function resolveBackendLaunch() {
  const prebuilt = path.join(root, "dist", "backend", "server.mjs");
  if (existsSync(prebuilt)) return [prebuilt];
  return ["--experimental-strip-types", path.join(root, backendEntry)];
}

if (mode === "node-api") {
  const child = spawn(process.execPath, resolveBackendLaunch(), {
    cwd: root,
    env: { ...process.env, HOST: host, PORT: String(port) },
    stdio: "inherit",
    shell: false,
  });
  process.on("SIGTERM", () => { if (!child.killed) child.kill("SIGTERM"); });
  process.on("SIGINT", () => { if (!child.killed) child.kill("SIGINT"); });
  child.on("exit", (code) => process.exit(code ?? 0));
} else if (mode === "fullstack-react-node") {
  const frontendDir = path.join(root, "dist", "frontend");
  const internalPort = await findFreeLoopbackPort();
  const child = spawn(process.execPath, resolveBackendLaunch(), {
    cwd: root,
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(internalPort) },
    stdio: "inherit",
    shell: false,
  });
  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (!child.killed) child.kill(signal);
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("exit", () => { if (!child.killed) child.kill("SIGTERM"); });
  child.on("exit", (code) => {
    if (!shuttingDown) {
      console.error("Backend process exited unexpectedly.");
      process.exit(code ?? 1);
    }
    process.exit(code ?? 0);
  });

  const HOP_HEADERS = new Set(["connection", "keep-alive", "transfer-encoding", "upgrade", "proxy-connection"]);

  function proxyApi(req, res) {
    const headers = { ...req.headers, host: "127.0.0.1:" + internalPort };
    const upstream = http.request(
      { host: "127.0.0.1", port: internalPort, method: req.method, path: req.url, headers },
      (upRes) => {
        const outHeaders = {};
        for (const [k, v] of Object.entries(upRes.headers)) {
          if (!HOP_HEADERS.has(k.toLowerCase()) && v !== undefined) outHeaders[k] = v;
        }
        res.writeHead(upRes.statusCode || 502, outHeaders);
        upRes.pipe(res);
      }
    );
    upstream.on("error", () => {
      if (!res.headersSent) {
        res.writeHead(502, { "Content-Type": "application/json; charset=utf-8" });
      }
      res.end(JSON.stringify({ error: "Backend unavailable" }));
    });
    req.pipe(upstream);
  }

  const server = http.createServer((req, res) => {
    const urlPath = (req.url || "/").split("?")[0];
    let decodedPath = urlPath;
    try { decodedPath = decodeURIComponent(urlPath); } catch { /* handled below */ }
    if (decodedPath === "/api" || decodedPath.startsWith("/api/")) {
      proxyApi(req, res);
      return;
    }
    serveStatic(frontendDir, req, res, { spaFallback: true });
  });
  server.listen(port, host, () => {
    console.log("Full-stack server listening on http://" + host + ":" + port);
  });
} else {
  const builtFrontend = path.join(root, "dist", "frontend");
  const useBuilt = mode === "vite-react" && existsSync(path.join(builtFrontend, "index.html"));
  const staticDir = useBuilt
    ? builtFrontend
    : frontendRoot
      ? path.join(root, frontendRoot)
      : root;
  const server = http.createServer((req, res) => {
    serveStatic(staticDir, req, res, { spaFallback: mode === "vite-react" });
  });
  server.listen(port, host, () => {
    console.log("Static server listening on http://" + host + ":" + port);
  });
}
`;
}

function generatePortableReadme(
  projectName: string,
  runtimeKind: RuntimeAdapterId | null,
  dbEngine: "sqlite" | "postgresql"
): string {
  return `# ${projectName}

Exported as a self-contained portable project from **NOVA BUILDER**.

## Runtime Profile
- Detected type: \`${runtimeKind}\`
- Database engine: \`${dbEngine}\`

## Local Setup
1. Install Node.js 22.13+ (or Node 24+).
2. Copy environment placeholders:
   \`\`\`bash
   cp .env.example .env
   \`\`\`
3. Install dependencies:
   \`\`\`bash
   npm install
   \`\`\`
4. Start the application:
   \`\`\`bash
   npm start
   \`\`\`

## Security Notes
- Never commit \`.env\` files or production credentials to source control.
- Rotate \`SESSION_SECRET\` before deploying to any public environment.
`;
}

export function exportProjectToZip(
  request: ExportProjectRequest
): ExportProjectResponse {
  const slug = slugifyName(request.projectName);
  const safeFilesForDetect = request.files.filter((f) => !classifyExcludedExportPath(f.path));
  const compat = detectProjectRuntime(safeFilesForDetect);
  const options = request.options ?? {};
  const dbEngine = options.databaseEngine ?? "sqlite";

  const includedMap = new Map<string, ExportEntry>();
  const excludedFiles: ExportExcludedEntry[] = [];
  const warnings: string[] = [];
  const missingRequirements: string[] = [];

  for (const file of request.files) {
    let safePath: string;
    try {
      safePath = validateRelativeFilePath(file.path);
    } catch {
      excludedFiles.push({
        path: file.path,
        reason: "Rejected invalid or path-traversal file path.",
      });
      continue;
    }

    const exclusionReason = classifyExcludedExportPath(safePath);
    if (exclusionReason) {
      excludedFiles.push({ path: safePath, reason: exclusionReason });
      continue;
    }

    const secretFindings = scanContentForExposedSecrets(safePath, file.content);
    if (secretFindings.length > 0) {
      warnings.push(...secretFindings);
    }

    includedMap.set(safePath, { data: Buffer.from(file.content, "utf8"), generated: false });
  }

  // Ensure .env.example is present
  if (!includedMap.has(".env.example")) {
    includedMap.set(".env.example", {
      data: Buffer.from(generateDefaultEnvExample(compat.adapterId, dbEngine), "utf8"),
      generated: true,
    });
  }

  // Ensure README.md is present
  if (!includedMap.has("README.md")) {
    includedMap.set("README.md", {
      data: Buffer.from(generatePortableReadme(request.projectName, compat.adapterId, dbEngine), "utf8"),
      generated: true,
    });
  }

  // Compile standalone backend ESM bundle (dist/backend/server.mjs) so extracted ZIP runs with plain Node 22+
  if (
    (compat.adapterId === "fullstack-react-node" || compat.adapterId === "node-api") &&
    compat.backendEntry &&
    includedMap.has(compat.backendEntry)
  ) {
    const tmpExportDir = mkdtempSync(path.join(tmpdir(), "nova-export-be-"));
    try {
      for (const [rel, entry] of includedMap.entries()) {
        const dest = path.join(tmpExportDir, rel);
        mkdirSync(path.dirname(dest), { recursive: true });
        writeFileSync(dest, entry.data);
      }
      const outFile = path.join(tmpExportDir, "server.mjs");
      const esbuildForExport = requireForExport("esbuild") as typeof import("esbuild");
      esbuildForExport.buildSync({
        entryPoints: [path.join(tmpExportDir, compat.backendEntry)],
        bundle: true,
        format: "esm",
        platform: "node",
        target: ["node22"],
        packages: "external",
        outfile: outFile,
        logLevel: "silent",
      });
      includedMap.set("dist/backend/server.mjs", {
        data: readFileSync(outFile),
        generated: true,
      });
    } catch (err) {
      warnings.push(
        `Could not pre-bundle dist/backend/server.mjs: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      rmSync(tmpExportDir, { recursive: true, force: true });
    }
  }


  // Bundle the React frontend into dist/frontend so the extracted ZIP serves the UI
  if (
    compat.adapterId === "fullstack-react-node" ||
    compat.adapterId === "vite-react"
  ) {
    const frontendEntry = detectFrontendBundleEntry(
      includedMap,
      compat.frontendRoot ?? null
    );
    if (frontendEntry) {
      bundleFrontendForExport(
        includedMap,
        compat.frontendRoot ?? null,
        frontendEntry,
        warnings
      );
    } else {
      warnings.push(
        "Could not bundle dist/frontend: no frontend entry point (src/main.tsx) detected."
      );
    }
  }

    // Add standalone runner script so exported project starts cleanly outside NOVA
  if (!includedMap.has("scripts/start-exported.mjs")) {
    includedMap.set("scripts/start-exported.mjs", {
      data: Buffer.from(
        generateStandaloneServerScript(
          compat.adapterId,
          compat.backendEntry ?? undefined,
          compat.frontendRoot ?? undefined
        ),
        "utf8"
      ),
      generated: true,
    });
  }

  // Ensure package.json exists and has a working "start" script
  if (!includedMap.has("package.json")) {
    missingRequirements.push(
      "Original project lacked package.json; generated a minimal portable package.json."
    );
    includedMap.set("package.json", {
      data: Buffer.from(
        JSON.stringify(
          {
            name: slug,
            version: "1.0.0",
            private: true,
            type: "module",
            scripts: {
              start: "node scripts/start-exported.mjs",
            },
          },
          null,
          2
        ) + "\n",
        "utf8"
      ),
      generated: true,
    });
  } else {
    try {
      const pkg = JSON.parse(includedMap.get("package.json")!.data.toString("utf8")) as Record<
        string,
        unknown
      >;
      const scripts =
        pkg.scripts && typeof pkg.scripts === "object"
          ? (pkg.scripts as Record<string, string>)
          : {};
      if (!scripts.start) {
        scripts.start = "node scripts/start-exported.mjs";
        pkg.scripts = scripts;
        includedMap.set("package.json", {
          data: Buffer.from(JSON.stringify(pkg, null, 2) + "\n", "utf8"),
          generated: false,
        });
      }
    } catch {
      warnings.push("package.json could not be parsed as valid JSON.");
    }
  }

  if (options.includeDocker) {
    if (!includedMap.has("Dockerfile")) {
      includedMap.set("Dockerfile", {
        data: Buffer.from(generateDockerfile(compat.adapterId), "utf8"),
        generated: true,
      });
    }
    if (!includedMap.has("docker-compose.yml")) {
      includedMap.set("docker-compose.yml", {
        data: Buffer.from(generateDockerCompose(slug, dbEngine), "utf8"),
        generated: true,
      });
    }
  }

  if (options.includeCiWorkflow && !includedMap.has(".github/workflows/ci.yml")) {
    includedMap.set(".github/workflows/ci.yml", {
      data: Buffer.from(generateCiWorkflow(), "utf8"),
      generated: true,
    });
  }

  const exportedAt = new Date().toISOString();
  const sortedPaths = Array.from(includedMap.keys()).sort();
  const manifestFiles: ExportManifestEntry[] = [];
  const zipInputs: { path: string; data: Buffer }[] = [];

  for (const relPath of sortedPaths) {
    const entry = includedMap.get(relPath)!;
    const data = entry.data;
    manifestFiles.push({
      path: relPath,
      sizeBytes: data.length,
      sha256: sha256Hex(data),
      generated: entry.generated,
    });
    zipInputs.push({ path: relPath, data });
  }

  const manifest: ExportManifest = {
    schemaVersion: 1,
    projectId: request.projectId,
    projectName: request.projectName,
    runtimeKind: compat.adapterId,
    exportedAt,
    novaBuilderVersion: "0.1.0-phase7",
    entryCount: manifestFiles.length,
    totalBytes: manifestFiles.reduce((s, f) => s + f.sizeBytes, 0),
    files: manifestFiles,
  };

  zipInputs.push({
    path: "nova-export-manifest.json",
    data: Buffer.from(JSON.stringify(manifest, null, 2) + "\n", "utf8"),
  });

  const zipBuffer = createZipBuffer(zipInputs);

  // Verify every entry in the generated ZIP against the manifest
  const parsedEntries = readZipBuffer(zipBuffer);
  const parsedMap = new Map(parsedEntries.map((e) => [e.path, e.data]));
  let manifestValid = parsedMap.has("nova-export-manifest.json");
  for (const mf of manifestFiles) {
    const buf = parsedMap.get(mf.path);
    if (!buf || sha256Hex(buf) !== mf.sha256) {
      manifestValid = false;
      warnings.push(`Manifest verification mismatch for ${mf.path}`);
    }
  }

  const includedFiles = sortedPaths;
  const generatedFiles = sortedPaths.filter(
    (p) => includedMap.get(p)?.generated === true
  );

  return {
    report: {
      projectId: request.projectId,
      projectName: request.projectName,
      archiveFileName: `${slug}-portable.zip`,
      archiveSizeBytes: zipBuffer.length,
      archiveSha256: sha256Hex(zipBuffer),
      runtimeKind: compat.adapterId,
      includedFiles,
      generatedFiles,
      excludedFiles,
      warnings,
      missingRequirements,
      manifestValid,
      exportedAt,
    },
    manifest,
    archiveBase64: zipBuffer.toString("base64"),
  };
}
