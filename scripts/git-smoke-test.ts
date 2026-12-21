import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { GitRepositoryManager } from "../gateway/git/gitRepositoryManager.js";
import { createGatewayServer } from "../gateway/server.js";

function runGit(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Smoke Peer",
      GIT_AUTHOR_EMAIL: "peer@nova-builder.local",
      GIT_COMMITTER_NAME: "Smoke Peer",
      GIT_COMMITTER_EMAIL: "peer@nova-builder.local",
    },
  });
}

async function postJson<T>(
  baseUrl: string,
  route: string,
  body: Record<string, unknown>
): Promise<{ status: number; data: T }> {
  const res = await fetch(`${baseUrl}${route}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

async function main() {
  const workDir = mkdtempSync(path.join(tmpdir(), "nova-git-smoke-"));
  const reposRoot = path.join(workDir, "repos");
  const bareRemote = path.join(workDir, "remote.git");
  const peerDir = path.join(workDir, "peer");
  const hookRepo = path.join(workDir, "hook-source");
  const hookMarker = path.join(workDir, "HOOK_RAN");

  mkdirSync(bareRemote, { recursive: true });
  runGit(bareRemote, ["init", "--bare", "-b", "main"]);

  const gitManager = new GitRepositoryManager({
    reposRoot,
    allowLocalRemotes: true,
    allowedLocalRoots: [workDir],
  });

  const { server } = createGatewayServer({
    host: "127.0.0.1",
    port: 0,
    gitManager,
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const projectId = "smoke-git-project";

  try {
    console.log(`[smoke:git] Gateway listening at ${baseUrl}`);

    // 1. Initialize project repository
    const init = await postJson<{ status: { initialized: boolean; branch: string } }>(
      baseUrl,
      "/api/git/init",
      {
        projectId,
        files: [
          { path: "README.md", content: "# Smoke Repo\n" },
          { path: "src/app.ts", content: "export const greeting = 'v1';\n" },
        ],
      }
    );
    assert.equal(init.status, 200);
    assert.equal(init.data.status.initialized, true);
    assert.equal(init.data.status.branch, "main");

    // 2. Stage all & commit
    assert.equal((await postJson(baseUrl, "/api/git/stage-all", { projectId })).status, 200);
    const c1 = await postJson<{ commit: { sha: string } }>(baseUrl, "/api/git/commit", {
      projectId,
      message: "Initial smoke commit",
    });
    assert.equal(c1.status, 200);
    assert.match(c1.data.commit.sha, /^[0-9a-f]{40}$/);

    // 3. Branch create & switch
    const br = await postJson<{ status: { branch: string } }>(
      baseUrl,
      "/api/git/branches/create",
      { projectId, name: "feat/smoke", checkout: true }
    );
    assert.equal(br.status, 200);
    assert.equal(br.data.status.branch, "feat/smoke");

    const swBack = await postJson<{ status: { branch: string } }>(
      baseUrl,
      "/api/git/branches/switch",
      { projectId, name: "main" }
    );
    assert.equal(swBack.status, 200);
    assert.equal(swBack.data.status.branch, "main");

    // 4. Add real bare remote & push
    assert.equal(
      (await postJson(baseUrl, "/api/git/remotes/add", {
        projectId,
        name: "origin",
        url: bareRemote,
      })).status,
      200
    );
    const push1 = await postJson<{ success: boolean }>(baseUrl, "/api/git/push", {
      projectId,
      remote: "origin",
      branch: "main",
    });
    assert.equal(push1.status, 200);
    assert.equal(push1.data.success, true);

    // 5. Peer pushes conflicting change, local commits conflicting change, pull triggers real conflict
    runGit(workDir, ["clone", bareRemote, peerDir]);
    writeFileSync(path.join(peerDir, "src/app.ts"), "export const greeting = 'peer-v2';\n");
    runGit(peerDir, ["add", "src/app.ts"]);
    runGit(peerDir, ["commit", "-m", "Peer update"]);
    runGit(peerDir, ["push", "origin", "main"]);

    await postJson(baseUrl, "/api/git/stage", {
      projectId,
      paths: ["src/app.ts"],
      files: [
        { path: "README.md", content: "# Smoke Repo\n" },
        { path: "src/app.ts", content: "export const greeting = 'local-v2';\n" },
      ],
    });
    await postJson(baseUrl, "/api/git/commit", {
      projectId,
      message: "Local update",
    });

    const pull = await postJson<{ conflicted?: boolean }>(baseUrl, "/api/git/pull", {
      projectId,
      remote: "origin",
      branch: "main",
    });
    assert.equal(pull.status, 200);
    assert.equal(pull.data.conflicted, true);

    // 6. Inspect conflicts, reject markers, resolve cleanly, complete merge, push
    const conflicts = await postJson<{ conflicts: { path: string; hasConflictMarkers: boolean }[] }>(
      baseUrl,
      "/api/git/conflicts",
      { projectId }
    );
    assert.equal(conflicts.status, 200);
    assert.equal(conflicts.data.conflicts.length, 1);
    assert.equal(conflicts.data.conflicts[0]?.hasConflictMarkers, true);

    const badResolve = await postJson(baseUrl, "/api/git/conflicts/resolve", {
      projectId,
      path: "src/app.ts",
      content: "<<<<<<< HEAD\na\n=======\nb\n>>>>>>> main\n",
    });
    assert.equal(badResolve.status, 400);

    const goodResolve = await postJson(baseUrl, "/api/git/conflicts/resolve", {
      projectId,
      path: "src/app.ts",
      content: "export const greeting = 'resolved-v2';\n",
    });
    assert.equal(goodResolve.status, 200);

    const mergeDone = await postJson<{ status: { mergeInProgress: boolean; clean: boolean } }>(
      baseUrl,
      "/api/git/merge/complete",
      { projectId, message: "Merge peer-v2 and local-v2", confirmed: true }
    );
    assert.equal(mergeDone.status, 200);
    assert.equal(mergeDone.data.status.mergeInProgress, false);
    assert.equal(mergeDone.data.status.clean, true);

    const push2 = await postJson<{ success: boolean }>(baseUrl, "/api/git/push", {
      projectId,
      remote: "origin",
      branch: "main",
    });
    assert.equal(push2.status, 200);
    assert.equal(push2.data.success, true);

    // 7. Verify imported Git hook NEVER executes
    mkdirSync(hookRepo, { recursive: true });
    runGit(hookRepo, ["init", "-b", "main"]);
    writeFileSync(path.join(hookRepo, "index.ts"), "export const ok = true;\n");
    runGit(hookRepo, ["add", "."]);
    runGit(hookRepo, ["commit", "-m", "Hook repo init"]);
    const hookFile = path.join(hookRepo, ".git", "hooks", "pre-commit");
    writeFileSync(hookFile, `#!/bin/sh\ntouch "${hookMarker}"\nexit 0\n`, "utf8");
    chmodSync(hookFile, 0o755);

    const imported = await postJson<{ hasGitHistory: boolean }>(
      baseUrl,
      "/api/git/import/local",
      { projectId: "smoke-hook-import", localPath: hookRepo }
    );
    assert.equal(imported.status, 200);
    assert.equal(imported.data.hasGitHistory, true);

    await postJson(baseUrl, "/api/git/stage", {
      projectId: "smoke-hook-import",
      paths: ["index.ts"],
      files: [{ path: "index.ts", content: "export const ok = false;\n" }],
    });
    await postJson(baseUrl, "/api/git/commit", {
      projectId: "smoke-hook-import",
      message: "Commit after hook import",
    });
    assert.equal(existsSync(hookMarker), false, "Imported Git hook MUST NOT execute");

    console.log("[smoke:git] All end-to-end real Git checks PASSED.");
  } finally {
    gitManager.disposeAll();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(workDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("[smoke:git] FAILED:", err);
  process.exit(1);
});
