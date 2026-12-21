import type { IncomingMessage, ServerResponse } from "node:http";
import type {
  GitApiErrorPayload,
  GitFileSnapshot,
} from "../../src/core/git/contracts.js";
import { ZipSecurityError } from "../export/zipArchive.js";
import type { GitRepositoryManager } from "./gitRepositoryManager.js";
import { GitRunnerError } from "./gitRunner.js";
import { GitValidationError } from "./gitValidation.js";

const GIT_MAX_BODY_BYTES = 16 * 1024 * 1024; // 16 MiB for ZIP imports and snapshots

export interface GitRouteHelpers {
  readJsonBody: (
    req: IncomingMessage,
    maxBytes: number
  ) => Promise<Record<string, unknown>>;
  sendJson: (res: ServerResponse, status: number, payload: unknown) => void;
}

function readString(body: Record<string, unknown>, key: string): string {
  const val = body[key];
  return typeof val === "string" ? val : "";
}

function readOptionalString(
  body: Record<string, unknown>,
  key: string
): string | undefined {
  const val = body[key];
  return typeof val === "string" && val.trim() ? val : undefined;
}

function readOptionalBoolean(
  body: Record<string, unknown>,
  key: string
): boolean | undefined {
  const val = body[key];
  return typeof val === "boolean" ? val : undefined;
}

function readOptionalNumber(
  body: Record<string, unknown>,
  key: string
): number | undefined {
  const val = body[key];
  return typeof val === "number" && Number.isFinite(val) ? val : undefined;
}

function readStringArray(
  body: Record<string, unknown>,
  key: string
): string[] {
  const val = body[key];
  if (!Array.isArray(val)) return [];
  return val.filter((item): item is string => typeof item === "string");
}

function readFiles(body: Record<string, unknown>): GitFileSnapshot[] | undefined {
  const raw = body.files;
  if (!Array.isArray(raw)) return undefined;
  const result: GitFileSnapshot[] = [];
  for (const item of raw) {
    if (
      item &&
      typeof item === "object" &&
      typeof (item as Record<string, unknown>).path === "string" &&
      typeof (item as Record<string, unknown>).content === "string"
    ) {
      result.push({
        path: (item as Record<string, unknown>).path as string,
        content: (item as Record<string, unknown>).content as string,
      });
    }
  }
  return result;
}

function sendGitError(
  sendJson: GitRouteHelpers["sendJson"],
  res: ServerResponse,
  err: unknown
): void {
  if (err instanceof GitValidationError) {
    const payload: GitApiErrorPayload = {
      category: err.category,
      message: err.message,
      statusCode: err.statusCode,
    };
    sendJson(res, err.statusCode, { error: payload });
    return;
  }

  if (err instanceof ZipSecurityError) {
    const payload: GitApiErrorPayload = {
      category: "security",
      message: err.message,
      statusCode: 400,
    };
    sendJson(res, 400, { error: payload });
    return;
  }

  if (err instanceof GitRunnerError) {
    const statusCode =
      err.category === "auth"
        ? 401
        : err.category === "conflict" || err.category === "dirty-tree"
          ? 409
          : err.category === "invalid-ref" || err.category === "not-a-repo"
            ? 400
            : err.category === "network"
              ? 502
              : 500;
    const payload: GitApiErrorPayload = {
      category: err.category,
      message: err.message,
      statusCode,
      details: err.stderr || undefined,
    };
    sendJson(res, statusCode, { error: payload });
    return;
  }

  const message =
    err instanceof Error ? err.message : "Unexpected Git gateway error.";
  const payload: GitApiErrorPayload = {
    category: "unknown",
    message,
    statusCode: 500,
  };
  sendJson(res, 500, { error: payload });
}

export async function handleGitRoute(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  gitManager: GitRepositoryManager,
  helpers: GitRouteHelpers
): Promise<boolean> {
  if (!pathname.startsWith("/api/git/")) {
    return false;
  }

  const { readJsonBody, sendJson } = helpers;

  const controller = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) controller.abort();
  });

  try {
    if (req.method === "GET" && pathname === "/api/git/auth-status") {
      sendJson(res, 200, gitManager.getAuthStatus());
      return true;
    }

    if (req.method !== "POST") {
      return false;
    }

    const body = await readJsonBody(req, GIT_MAX_BODY_BYTES);
    const projectId = readString(body, "projectId");
    const files = readFiles(body);

    switch (pathname) {
      case "/api/git/init": {
        const result = await gitManager.initRepository(projectId, files ?? [], {
          defaultBranch: readOptionalString(body, "defaultBranch"),
          authorName: readOptionalString(body, "authorName"),
          authorEmail: readOptionalString(body, "authorEmail"),
        });
        sendJson(res, 200, result);
        return true;
      }

      case "/api/git/status": {
        const status = await gitManager.getStatus(projectId, files);
        sendJson(res, 200, status);
        return true;
      }

      case "/api/git/diff": {
        const diff = await gitManager.getDiff(projectId, readString(body, "path"), {
          staged: readOptionalBoolean(body, "staged"),
          files,
        });
        sendJson(res, 200, diff);
        return true;
      }

      case "/api/git/stage": {
        const result = await gitManager.stageFiles(
          projectId,
          readStringArray(body, "paths"),
          files
        );
        sendJson(res, 200, result);
        return true;
      }

      case "/api/git/unstage": {
        const result = await gitManager.unstageFiles(
          projectId,
          readStringArray(body, "paths"),
          files
        );
        sendJson(res, 200, result);
        return true;
      }

      case "/api/git/stage-all": {
        const result = await gitManager.stageAll(projectId, files);
        sendJson(res, 200, result);
        return true;
      }

      case "/api/git/unstage-all": {
        const result = await gitManager.unstageAll(projectId, files);
        sendJson(res, 200, result);
        return true;
      }

      case "/api/git/discard": {
        const result = await gitManager.discardChanges(
          projectId,
          readStringArray(body, "paths"),
          Boolean(body.confirmed),
          files
        );
        sendJson(res, 200, result);
        return true;
      }

      case "/api/git/commit": {
        const result = await gitManager.createCommit(
          projectId,
          readString(body, "message"),
          {
            authorName: readOptionalString(body, "authorName"),
            authorEmail: readOptionalString(body, "authorEmail"),
            files,
          }
        );
        sendJson(res, 200, result);
        return true;
      }

      case "/api/git/branches": {
        const branches = await gitManager.listBranches(projectId);
        sendJson(res, 200, { branches });
        return true;
      }

      case "/api/git/branches/create": {
        const result = await gitManager.createBranch(
          projectId,
          readString(body, "name"),
          {
            startPoint: readOptionalString(body, "startPoint"),
            checkout: readOptionalBoolean(body, "checkout") ?? true,
          }
        );
        sendJson(res, 200, result);
        return true;
      }

      case "/api/git/branches/rename": {
        const result = await gitManager.renameBranch(
          projectId,
          readString(body, "oldName"),
          readString(body, "newName")
        );
        sendJson(res, 200, result);
        return true;
      }

      case "/api/git/branches/switch": {
        const result = await gitManager.switchBranch(
          projectId,
          readString(body, "name"),
          {
            force: readOptionalBoolean(body, "force"),
            files,
          }
        );
        sendJson(res, 200, result);
        return true;
      }

      case "/api/git/branches/delete": {
        const result = await gitManager.deleteBranch(
          projectId,
          readString(body, "name"),
          {
            force: readOptionalBoolean(body, "force"),
          }
        );
        sendJson(res, 200, result);
        return true;
      }

      case "/api/git/history": {
        const page = await gitManager.getCommitHistory(projectId, {
          limit: readOptionalNumber(body, "limit"),
          skip: readOptionalNumber(body, "skip"),
          branch: readOptionalString(body, "branch"),
        });
        sendJson(res, 200, page);
        return true;
      }

      case "/api/git/commit-detail": {
        const detail = await gitManager.getCommitDetail(
          projectId,
          readString(body, "sha")
        );
        sendJson(res, 200, detail);
        return true;
      }

      case "/api/git/compare": {
        const comparison = await gitManager.compareCommits(
          projectId,
          readString(body, "baseSha"),
          readString(body, "headSha")
        );
        sendJson(res, 200, comparison);
        return true;
      }

      case "/api/git/restore-file": {
        const result = await gitManager.restoreFileFromCommit(
          projectId,
          readString(body, "sha"),
          readString(body, "path")
        );
        sendJson(res, 200, result);
        return true;
      }

      case "/api/git/revert": {
        const result = await gitManager.revertCommit(
          projectId,
          readString(body, "sha")
        );
        sendJson(res, 200, result);
        return true;
      }

      case "/api/git/branch-from-commit": {
        const result = await gitManager.createBranchFromCommit(
          projectId,
          readString(body, "sha"),
          readString(body, "name"),
          readOptionalBoolean(body, "checkout") ?? true
        );
        sendJson(res, 200, result);
        return true;
      }

      case "/api/git/remotes": {
        const remotes = await gitManager.listRemotes(projectId);
        sendJson(res, 200, { remotes });
        return true;
      }

      case "/api/git/remotes/add": {
        const result = await gitManager.addRemote(
          projectId,
          readString(body, "name"),
          readString(body, "url")
        );
        sendJson(res, 200, result);
        return true;
      }

      case "/api/git/remotes/remove": {
        const result = await gitManager.removeRemote(
          projectId,
          readString(body, "name")
        );
        sendJson(res, 200, result);
        return true;
      }

      case "/api/git/fetch": {
        const result = await gitManager.fetchRemote(
          projectId,
          readOptionalString(body, "remote") ?? "origin",
          { signal: controller.signal }
        );
        sendJson(res, 200, result);
        return true;
      }

      case "/api/git/pull": {
        const result = await gitManager.pullRemote(
          projectId,
          readOptionalString(body, "remote") ?? "origin",
          readOptionalString(body, "branch"),
          { signal: controller.signal }
        );
        sendJson(res, 200, result);
        return true;
      }

      case "/api/git/push": {
        const result = await gitManager.pushRemote(
          projectId,
          readOptionalString(body, "remote") ?? "origin",
          readOptionalString(body, "branch"),
          {
            setUpstream: readOptionalBoolean(body, "setUpstream"),
            signal: controller.signal,
          }
        );
        sendJson(res, 200, result);
        return true;
      }

      case "/api/git/conflicts": {
        const conflicts = await gitManager.getConflicts(projectId);
        sendJson(res, 200, { conflicts });
        return true;
      }

      case "/api/git/conflicts/resolve": {
        const result = await gitManager.resolveConflict(
          projectId,
          readString(body, "path"),
          readString(body, "content")
        );
        sendJson(res, 200, result);
        return true;
      }

      case "/api/git/merge/abort": {
        const result = await gitManager.abortMerge(projectId);
        sendJson(res, 200, result);
        return true;
      }

      case "/api/git/merge/complete": {
        const result = await gitManager.completeMerge(
          projectId,
          readString(body, "message"),
          Boolean(body.confirmed)
        );
        sendJson(res, 200, result);
        return true;
      }

      case "/api/git/import/local": {
        const result = await gitManager.importFromLocalPath(
          projectId,
          readString(body, "localPath"),
          readOptionalString(body, "projectName")
        );
        sendJson(res, 200, result);
        return true;
      }

      case "/api/git/import/zip": {
        const result = await gitManager.importFromZip(
          projectId,
          readString(body, "zipBase64"),
          readOptionalString(body, "projectName")
        );
        sendJson(res, 200, result);
        return true;
      }

      case "/api/git/import/remote": {
        const result = await gitManager.importFromRemote(
          projectId,
          readString(body, "remoteUrl"),
          {
            projectName: readOptionalString(body, "projectName"),
            branch: readOptionalString(body, "branch"),
            depth: readOptionalNumber(body, "depth"),
            signal: controller.signal,
          }
        );
        sendJson(res, 200, result);
        return true;
      }

      default:
        return false;
    }
  } catch (err) {
    sendGitError(sendJson, res, err);
    return true;
  }
}
