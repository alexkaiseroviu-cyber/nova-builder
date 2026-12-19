// @vitest-environment node
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DeploymentManager } from "../../gateway/deployment/deploymentManager";
import { ProjectService } from "../core/projects/projectService";
import { MemoryStorageAdapter } from "../core/storage/memoryAdapter";

async function getFullstackFiles(name: string) {
  const svc = new ProjectService(new MemoryStorageAdapter());
  const proj = await svc.createProject({ name, templateId: "fullstack-app" });
  return proj.files.map((f) => ({ path: f.path, content: f.content }));
}

describe("Phase 7 review fixes — live Vercel & Cloudflare uploads", () => {
  it("includes generated vercel.json in the live Vercel upload and filters secret/build files", async () => {
    const files = await getFullstackFiles("Vercel Upload");
    let payload: { files?: { file: string; data: string }[] } | null = null;
    const mockFetch = async (url: string, init?: RequestInit): Promise<Response> => {
      if (url.endsWith("/v13/deployments") && init?.method === "POST") {
        payload = JSON.parse(String(init.body)) as { files?: { file: string; data: string }[] };
        return new Response(
          JSON.stringify({ id: "dpl_vercel_1", url: "vercel-upload.vercel.app", readyState: "READY" }),
          { status: 200 }
        );
      }
      return new Response("unexpected", { status: 500 });
    };
    const manager = new DeploymentManager({
      env: { VERCEL_TOKEN: "vercel_test_token_123456" },
      fetchImpl: mockFetch,
    });
    const rec = await manager.execute({
      providerId: "vercel",
      projectId: "p-vercel-upload",
      projectName: "Vercel Upload",
      files: [
        ...files,
        { path: ".env", content: "SESSION_SECRET=hidden" },
        { path: "certs/server.pem", content: "PEM" },
        { path: "certs/server.key", content: "KEY" },
        { path: ".nova-data/app.sqlite", content: "db" },
        { path: "node_modules/x/index.js", content: "x" },
      ],
      mode: "deploy",
      confirmed: true,
      config: { connectorId: "vercel", targetName: "vercel-upload", environment: "production" },
    });
    expect(rec.state).toBe("succeeded");
    expect(payload).not.toBeNull();
    const uploaded = payload!.files ?? [];
    const paths = uploaded.map((f) => f.file);
    const vercelJson = uploaded.find((f) => f.file === "vercel.json");
    expect(vercelJson).toBeDefined();
    expect(JSON.parse(vercelJson!.data)).toHaveProperty("rewrites");
    expect(paths).toContain("frontend/index.html");
    for (const secret of [".env", "certs/server.pem", "certs/server.key", ".nova-data/app.sqlite", "node_modules/x/index.js"]) {
      expect(paths).not.toContain(secret);
    }
    expect(rec.logs.some((l) => l.message.includes("generated deployment config"))).toBe(true);
  });

  it("does not override a project-provided vercel.json", async () => {
    const files = await getFullstackFiles("Vercel Custom");
    let payload: { files?: { file: string; data: string }[] } | null = null;
    const manager = new DeploymentManager({
      env: { VERCEL_TOKEN: "vercel_test_token_123456" },
      fetchImpl: async (_url, init) => {
        payload = JSON.parse(String(init?.body)) as { files?: { file: string; data: string }[] };
        return new Response(JSON.stringify({ id: "d2", url: "x.vercel.app", readyState: "READY" }), { status: 200 });
      },
    });
    await manager.execute({
      providerId: "vercel",
      projectId: "p-vercel-custom",
      projectName: "Vercel Custom",
      files: [...files, { path: "vercel.json", content: '{"custom":true}' }],
      mode: "deploy",
      confirmed: true,
      config: { connectorId: "vercel", targetName: "vercel-custom" },
    });
    const matches = (payload!.files ?? []).filter((f) => f.file === "vercel.json");
    expect(matches).toHaveLength(1);
    expect(matches[0]!.data).toBe('{"custom":true}');
  });

  it("uploads project files via Cloudflare Pages Direct Upload multipart form (not just { branch })", async () => {
    const files = await getFullstackFiles("Cloudflare Upload");
    let captured: { url: string; form: FormData | null; contentType: string | null } | null = null;
    const mockFetch = async (url: string, init?: RequestInit): Promise<Response> => {
      captured = {
        url,
        form: init?.body instanceof FormData ? init.body : null,
        contentType: new Headers(init?.headers).get("content-type"),
      };
      return new Response(
        JSON.stringify({
          success: true,
          result: { id: "cf_dep_1", url: "https://cf123.cloudflare-upload.pages.dev", latest_stage: { status: "success" } },
        }),
        { status: 200 }
      );
    };
    const manager = new DeploymentManager({
      env: { CLOUDFLARE_API_TOKEN: "cf_test_token_123456", CLOUDFLARE_ACCOUNT_ID: "acct123" },
      fetchImpl: mockFetch,
    });
    const rec = await manager.execute({
      providerId: "cloudflare",
      projectId: "p-cf-upload",
      projectName: "Cloudflare Upload",
      files: [
        ...files,
        { path: ".env", content: "SESSION_SECRET=hidden" },
        { path: "private.key", content: "KEY" },
      ],
      mode: "deploy",
      confirmed: true,
      config: { connectorId: "cloudflare", targetName: "cloudflare-upload", environment: "production" },
    });
    expect(rec.state).toBe("succeeded");
    expect(captured).not.toBeNull();
    expect(captured!.url).toBe(
      "https://api.cloudflare.com/client/v4/accounts/acct123/pages/projects/cloudflare-upload/deployments"
    );
    expect(captured!.contentType).toBeNull();
    const form = captured!.form;
    expect(form).not.toBeNull();

    const manifestRaw = form!.get("manifest");
    expect(typeof manifestRaw).toBe("string");
    const manifest = JSON.parse(String(manifestRaw)) as Record<string, string>;
    expect(manifest["/frontend/index.html"]).toBeDefined();
    expect(manifest["/wrangler.toml"]).toBeDefined();
    expect(manifest["/.env"]).toBeUndefined();
    expect(manifest["/private.key"]).toBeUndefined();

    const indexContent = files.find((f) => f.path === "frontend/index.html")!.content;
    const expectedHash = createHash("sha256").update(indexContent, "utf8").digest("hex");
    expect(manifest["/frontend/index.html"]).toBe(expectedHash);
    const blob = form!.get(expectedHash);
    expect(blob).toBeInstanceOf(Blob);
    expect(await (blob as Blob).text()).toBe(indexContent);
    expect(form!.get("branch")).toBe("main");

    // Every manifest entry has a corresponding uploaded file part
    for (const hash of Object.values(manifest)) {
      expect(form!.get(hash)).toBeInstanceOf(Blob);
    }
    expect(rec.logs.some((l) => l.message.includes("Direct Upload"))).toBe(true);
  });
});
