import type { IncomingMessage, ServerResponse } from "node:http";
import type {
  DiagnosticCategory,
  VerificationRunMode,
} from "../../src/core/debugging/contracts.js";
import type { VerificationRunner } from "./verificationRunner.js";

const VERIFICATION_MAX_BODY_BYTES = 16 * 1024 * 1024;

export interface VerificationRouteHelpers {
  readJsonBody: (
    req: IncomingMessage,
    maxBytes: number
  ) => Promise<Record<string, unknown>>;
  sendJson: (res: ServerResponse, status: number, payload: unknown) => void;
}

function parseFiles(raw: unknown): { path: string; content: string }[] {
  if (!Array.isArray(raw)) return [];
  const files: { path: string; content: string }[] = [];
  for (const item of raw) {
    if (
      item &&
      typeof item === "object" &&
      typeof (item as { path?: unknown }).path === "string" &&
      typeof (item as { content?: unknown }).content === "string"
    ) {
      files.push({
        path: (item as { path: string }).path,
        content: (item as { content: string }).content,
      });
    }
  }
  return files;
}

function parseStringArray(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.filter((v): v is string => typeof v === "string");
}

export async function handleVerificationRoute(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  url: URL,
  runner: VerificationRunner,
  helpers: VerificationRouteHelpers
): Promise<boolean> {
  if (!pathname.startsWith("/api/verification/")) {
    return false;
  }

  try {
    if (req.method === "POST" && pathname === "/api/verification/detect") {
      const body = await helpers.readJsonBody(req, VERIFICATION_MAX_BODY_BYTES);
      const files = parseFiles(body.files);
      const checks = runner.detectChecks(files);
      helpers.sendJson(res, 200, { checks });
      return true;
    }

    if (req.method === "POST" && pathname === "/api/verification/run") {
      const body = await helpers.readJsonBody(req, VERIFICATION_MAX_BODY_BYTES);
      const projectId =
        typeof body.projectId === "string" ? body.projectId.trim() : "";
      if (!projectId) {
        helpers.sendJson(res, 400, { error: "projectId is required." });
        return true;
      }
      const files = parseFiles(body.files);
      const rawMode = typeof body.mode === "string" ? body.mode : "relevant";
      const mode: VerificationRunMode =
        rawMode === "all" ||
        rawMode === "selected" ||
        rawMode === "failed_only" ||
        rawMode === "relevant"
          ? rawMode
          : "relevant";

      const timeoutMs =
        typeof body.timeoutMs === "number" && Number.isFinite(body.timeoutMs)
          ? body.timeoutMs
          : undefined;

      const controller = new AbortController();
      res.on("close", () => {
        if (!res.writableEnded) controller.abort();
      });

      const summary = await runner.runVerification(
        {
          projectId,
          files,
          mode,
          checkIds: parseStringArray(body.checkIds),
          changedFiles: parseStringArray(body.changedFiles),
          diagnosticCategories: parseStringArray(
            body.diagnosticCategories
          ) as DiagnosticCategory[] | undefined,
          previousFailedCheckIds: parseStringArray(body.previousFailedCheckIds),
          timeoutMs,
        },
        controller.signal
      );

      helpers.sendJson(res, 200, summary);
      return true;
    }

    if (req.method === "POST" && pathname === "/api/verification/cancel") {
      const body = await helpers.readJsonBody(req, 64 * 1024);
      const projectId =
        typeof body.projectId === "string" ? body.projectId.trim() : "";
      const runId = typeof body.runId === "string" ? body.runId.trim() : undefined;
      if (!projectId) {
        helpers.sendJson(res, 400, { error: "projectId is required." });
        return true;
      }
      const canceled = runner.cancelRun(projectId, runId);
      helpers.sendJson(res, 200, { canceled });
      return true;
    }

    if (req.method === "GET" && pathname === "/api/verification/status") {
      const projectId = url.searchParams.get("projectId")?.trim() ?? "";
      if (!projectId) {
        helpers.sendJson(res, 400, { error: "projectId query parameter is required." });
        return true;
      }
      helpers.sendJson(res, 200, runner.getStatus(projectId));
      return true;
    }

    if (req.method === "GET" && pathname === "/api/verification/history") {
      const projectId = url.searchParams.get("projectId")?.trim() ?? "";
      if (!projectId) {
        helpers.sendJson(res, 400, { error: "projectId query parameter is required." });
        return true;
      }
      helpers.sendJson(res, 200, { runs: runner.getHistory(projectId) });
      return true;
    }

    return false;
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Verification route error.";
    const status = message.includes("already in progress") ? 409 : 400;
    helpers.sendJson(res, status, { error: message });
    return true;
  }
}
