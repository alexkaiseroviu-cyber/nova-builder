// @vitest-environment node
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { exportProjectToZip } from "../../gateway/export/projectExporter";
import { extractZipSafely } from "../../gateway/export/zipArchive";

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => resolve(typeof addr === "object" && addr ? addr.port : 0));
    });
    srv.on("error", reject);
  });
}

function rawGet(
  port: number,
  rawPath: string,
  method = "GET"
): Promise<{ status: number; contentType: string; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: rawPath, method }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (d) => (body += d));
      res.on("end", () =>
        resolve({
          status: res.statusCode ?? 0,
          contentType: String(res.headers["content-type"] ?? ""),
          body,
        })
      );
    });
    req.on("error", reject);
    req.end();
  });
}

async function waitUntilUp(port: number): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      await rawGet(port, "/");
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw new Error("Exported server did not start.");
}

const children: ChildProcess[] = [];
const dirs: string[] = [];

afterAll(async () => {
  for (const c of children) if (!c.killed) c.kill("SIGTERM");
  await new Promise((r) => setTimeout(r, 300));
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

async function exportAndStart(
  name: string,
  files: { path: string; content: string }[]
): Promise<{ port: number; dir: string; included: string[]; runtimeKind: string | null }> {
  const res = await exportProjectToZip({ projectId: "p-" + name, projectName: name, files });
  expect(res.report.manifestValid).toBe(true);
  const dir = path.join(tmpdir(), "nova-export-sec-" + name + "-" + Date.now());
  mkdirSync(dir, { recursive: true });
  dirs.push(dir);
  extractZipSafely(Buffer.from(res.archiveBase64, "base64"), dir);
  const port = await freePort();
  const child = spawn(process.execPath, ["scripts/start-exported.mjs"], {
    cwd: dir,
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
    stdio: "ignore",
  });
  children.push(child);
  await waitUntilUp(port);
  return { port, dir, included: res.report.includedFiles, runtimeKind: res.report.runtimeKind };
}

describe("Phase 7 review fixes — portable export frontend + safe static server", () => {
  it("bundles the Vite React frontend into dist/frontend and serves it with SPA fallback", async () => {
    const started = await exportAndStart("vite-export-app", [
      {
        path: "index.html",
        content:
          '<!doctype html><html><head><title>Vite</title></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>',
      },
      {
        path: "src/main.tsx",
        content:
          'import { createRoot } from "react-dom/client";\nimport "./styles.css";\ncreateRoot(document.getElementById("root")!).render(<h1>Hello export</h1>);\n',
      },
      { path: "src/styles.css", content: "h1 { color: red; }" },
      { path: "package.json", content: '{"name":"vite-export-app","type":"module"}' },
    ]);
    expect(started.runtimeKind).toBe("vite-react");
    expect(started.included).toContain("dist/frontend/index.html");
    expect(started.included).toContain("dist/frontend/assets/app.js");
    expect(started.included).toContain("dist/frontend/assets/app.css");

    const root = await rawGet(started.port, "/");
    expect(root.status).toBe(200);
    expect(root.contentType).toContain("text/html");
    expect(root.body).toContain("./assets/app.js");
    expect(root.body).toContain("./assets/app.css");
    expect(root.body).not.toContain("/src/main.tsx");

    const js = await rawGet(started.port, "/assets/app.js");
    expect(js.status).toBe(200);
    expect(js.contentType).toContain("javascript");
    expect(js.body).toContain("Hello export");

    const css = await rawGet(started.port, "/assets/app.css");
    expect(css.status).toBe(200);
    expect(css.contentType).toContain("text/css");

    const spa = await rawGet(started.port, "/dashboard/settings");
    expect(spa.status).toBe(200);
    expect(spa.body).toContain("./assets/app.js");
  }, 30_000);

  it("safely rejects traversal, encoded traversal, sibling-prefix paths, and directory reads", async () => {
    const started = await exportAndStart("static-sec-app", [
      { path: "index.html", content: "<!doctype html><html><body><h1>Static OK</h1></body></html>" },
      { path: "style.css", content: "body{margin:0}" },
      { path: "docs/readme.txt", content: "hello" },
      { path: "pages/index.html", content: "<html><body>pages index</body></html>" },
    ]);
    expect(started.runtimeKind).toBe("static-web");

    // Sibling directory sharing the static root's name prefix
    const sibling = started.dir + "-other";
    mkdirSync(sibling, { recursive: true });
    dirs.push(sibling);
    writeFileSync(path.join(sibling, "secret.txt"), "SIBLING_SECRET");
    const siblingName = path.basename(sibling);

    const ok = await rawGet(started.port, "/");
    expect(ok.status).toBe(200);
    expect(ok.body).toContain("Static OK");
    expect(ok.contentType).toContain("text/html");
    const css = await rawGet(started.port, "/style.css");
    expect(css.contentType).toContain("text/css");
    const txt = await rawGet(started.port, "/docs/readme.txt");
    expect(txt.status).toBe(200);
    expect(txt.contentType).toContain("text/plain");

    for (const attack of [
      "/../" + siblingName + "/secret.txt",
      "/../../../../etc/passwd",
      "/%2e%2e/%2e%2e/%2e%2e/etc/passwd",
      "/%2e%2e/" + siblingName + "/secret.txt",
      "/..%2f..%2fetc/passwd",
    ]) {
      const res = await rawGet(started.port, attack);
      expect([400, 403, 404], attack).toContain(res.status);
      expect(res.body, attack).not.toContain("SIBLING_SECRET");
      expect(res.body, attack).not.toContain("root:");
    }
    // Sibling-prefix and parent traversal must be explicitly forbidden
    expect((await rawGet(started.port, "/../" + siblingName + "/secret.txt")).status).toBe(403);
    expect((await rawGet(started.port, "/%2e%2e/%2e%2e/etc/passwd")).status).toBe(403);

    const malformed = await rawGet(started.port, "/%E0%A4%A");
    expect(malformed.status).toBe(400);

    const nul = await rawGet(started.port, "/index.html%00.txt");
    expect(nul.status).toBe(400);

    // Directory without index.html must not crash the server
    const dirNoIndex = await rawGet(started.port, "/docs");
    expect(dirNoIndex.status).toBe(404);
    // Directory with index.html serves that index
    const dirIndex = await rawGet(started.port, "/pages/");
    expect(dirIndex.status).toBe(200);
    expect(dirIndex.body).toContain("pages index");

    // Server still alive after all of the above
    const alive = await rawGet(started.port, "/");
    expect(alive.status).toBe(200);

    const head = await rawGet(started.port, "/", "HEAD");
    expect(head.status).toBe(200);
    expect(head.body).toBe("");
  }, 30_000);
});
