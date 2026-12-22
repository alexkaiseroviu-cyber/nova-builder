import type { IncomingMessage, ServerResponse } from "node:http";
import type { RuntimeFileInput } from "../../src/core/runtime/contracts.js";
import type {
  SandboxBackendKind,
  SandboxNetworkPolicy,
  SandboxResourceLimits,
} from "../../src/core/sandbox/contracts.js";
import type { SandboxManager } from "./sandboxManager.js";
import { SandboxSecurityError } from "./sandboxValidation.js";

export interface SandboxRouteHelpers {
  readJsonBody: (req: IncomingMessage, maxBytes: number) => Promise<Record<string, unknown>>;
  sendJson: (res: ServerResponse, statusCode: number, body: unknown) => void;
  sendError: (res: ServerResponse, statusCode: number, code: string, message: string) => void;
  maxBodyBytes: number;
}

function parseFiles(raw: unknown): RuntimeFileInput[] {
  if (!Array.isArray(raw)) return [];
  const out: RuntimeFileInput[] = [];
  for (const item of raw) {
    if (
      item &&
      typeof item === "object" &&
      typeof (item as { path?: unknown }).path === "string" &&
      typeof (item as { content?: unknown }).content === "string"
    ) {
      out.push({
        path: (item as { path: string }).path,
        content: (item as { content: string }).content,
      });
    }
  }
  return out;
}

export async function handleSandboxRoute(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  searchParams: URLSearchParams,
  sandboxManager: SandboxManager,
  helpers: SandboxRouteHelpers
): Promise<boolean> {
  if (!pathname.startsWith("/api/sandbox/")) {
    return false;
  }

  try {
    if (req.method === "GET" && pathname === "/api/sandbox/capabilities") {
      const caps = await sandboxManager.getCapabilities();
      helpers.sendJson(res, 200, caps);
      return true;
    }

    if (req.method === "GET" && pathname === "/api/sandbox/list") {
      helpers.sendJson(res, 200, { instances: sandboxManager.listInstances() });
      return true;
    }

    if (req.method === "GET" && pathname === "/api/sandbox/status") {
      const projectId = searchParams.get("projectId") ?? "";
      if (!projectId) {
        helpers.sendError(res, 400, "invalid_request", "Missing projectId query parameter.");
        return true;
      }
      helpers.sendJson(res, 200, { instance: sandboxManager.getStatus(projectId) });
      return true;
    }

    if (req.method === "POST" && pathname === "/api/sandbox/start") {
      const body = await helpers.readJsonBody(req, Math.max(helpers.maxBodyBytes, 8 * 1024 * 1024));
      const projectId = typeof body.projectId === "string" ? body.projectId : "";
      if (!projectId) {
        helpers.sendError(res, 400, "invalid_request", "Missing projectId.");
        return true;
      }
      const backend =
        body.backend === "docker-oci" || body.backend === "local-process"
          ? (body.backend as SandboxBackendKind)
          : "local-process";
      const networkPolicy =
        body.networkPolicy === "none" ||
        body.networkPolicy === "loopback-only" ||
        body.networkPolicy === "bridge-restricted"
          ? (body.networkPolicy as SandboxNetworkPolicy)
          : undefined;
      const mode =
        body.mode === "frontend" || body.mode === "backend" || body.mode === "fullstack"
          ? body.mode
          : undefined;

      const controller = new AbortController();
      res.on("close", () => {
        if (!res.writableEnded) controller.abort();
      });

      const snapshot = await sandboxManager.start(
        {
          projectId,
          backend,
          mode,
          enablePostgres: body.enablePostgres === true,
          networkPolicy,
          resourceLimits:
            body.resourceLimits && typeof body.resourceLimits === "object"
              ? (body.resourceLimits as Partial<SandboxResourceLimits>)
              : undefined,
          image: typeof body.image === "string" ? body.image : undefined,
        },
        parseFiles(body.files),
        controller.signal
      );
      helpers.sendJson(res, 200, snapshot);
      return true;
    }

    if (req.method === "POST" && pathname === "/api/sandbox/stop") {
      const body = await helpers.readJsonBody(req, helpers.maxBodyBytes);
      const projectId = typeof body.projectId === "string" ? body.projectId : "";
      if (!projectId) {
        helpers.sendError(res, 400, "invalid_request", "Missing projectId.");
        return true;
      }
      const instance = await sandboxManager.stop(projectId);
      helpers.sendJson(res, 200, { instance });
      return true;
    }

    if (req.method === "POST" && pathname === "/api/sandbox/sync") {
      const body = await helpers.readJsonBody(req, Math.max(helpers.maxBodyBytes, 8 * 1024 * 1024));
      const projectId = typeof body.projectId === "string" ? body.projectId : "";
      if (!projectId) {
        helpers.sendError(res, 400, "invalid_request", "Missing projectId.");
        return true;
      }
      const deletedPaths = Array.isArray(body.deletedPaths)
        ? body.deletedPaths.filter((p): p is string => typeof p === "string")
        : undefined;
      const result = await sandboxManager.syncFiles(
        projectId,
        parseFiles(body.files),
        deletedPaths
      );
      helpers.sendJson(res, 200, result);
      return true;
    }

    if (req.method === "POST" && pathname === "/api/sandbox/health") {
      const body = await helpers.readJsonBody(req, helpers.maxBodyBytes);
      const projectId = typeof body.projectId === "string" ? body.projectId : "";
      if (!projectId) {
        helpers.sendError(res, 400, "invalid_request", "Missing projectId.");
        return true;
      }
      const report = await sandboxManager.healthCheck(projectId);
      helpers.sendJson(res, 200, report);
      return true;
    }

    if (req.method === "POST" && pathname === "/api/sandbox/cleanup-stale") {
      const report = await sandboxManager.cleanupStale();
      helpers.sendJson(res, 200, report);
      return true;
    }

    return false;
  } catch (err) {
    if (err instanceof SandboxSecurityError) {
      helpers.sendError(res, 400, err.code, err.message);
      return true;
    }
    const message = err instanceof Error ? err.message : "Sandbox operation failed.";
    helpers.sendError(res, 500, "sandbox_error", message);
    return true;
  }
}
