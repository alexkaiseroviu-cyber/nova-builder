// @vitest-environment node
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GitRepositoryManager } from "../../gateway/git/gitRepositoryManager.js";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runRawGit(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Peer Dev",
      GIT_AUTHOR_EMAIL: "peer@example.com",
      GIT_COMMITTER_NAME: "Peer Dev",
      GIT_COMMITTER_EMAIL: "peer@example.com",
    },
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Phase 9 — Real Git Core Operations", () => {
  it("initializes a real Git repo, preserves existing .git, stages, diffs, discards, and commits cleanly", async () => {
    const reposRoot = createTempDir("nova-git-core-");
    const manager = new GitRepositoryManager({ reposRoot });
    const projectId = "proj-core-1";

    const initialFiles = [
      { path: "package.json", content: JSON.stringify({ name: "demo", dependencies: { react: "^19.0.0" } }, null, 2) },
      { path: "src/App.tsx", content: "export function App() { return <h1>Hello</h1>; }\n" },
    ];

    const initRes = await manager.initRepository(projectId, initialFiles);
    expect(initRes.status.initialized).toBe(true);
    expect(initRes.status.branch).toBe("main");
    expect(initRes.files?.some((f) => f.path === ".gitignore")).toBe(true);

    // Stage only package.json and commit — src/App.tsx stays untracked
    await manager.stageFiles(projectId, ["package.json", ".gitignore"]);
    const commit1 = await manager.createCommit(projectId, "Initial package setup");
    expect(commit1.commit.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(commit1.changedFiles).toContain("package.json");
    expect(commit1.status.untracked.some((f) => f.path === "src/App.tsx")).toBe(true);

    // Re-running initRepository must detect existing .git and preserve commit history
    const reinit = await manager.initRepository(projectId, initialFiles);
    expect(reinit.message).toContain("preserved");
    expect(reinit.status.lastCommit?.sha).toBe(commit1.commit.sha);

    // Stage all & commit src/App.tsx
    await manager.stageAll(projectId);
    const commit2 = await manager.createCommit(projectId, "Add App component");
    expect(commit2.status.clean).toBe(true);

    // Modify src/App.tsx and verify unstaged diff + staged diff
    const modifiedFiles = [
      ...initialFiles.slice(0, 1),
      { path: "src/App.tsx", content: "export function App() { return <h1>Updated</h1>; }\n" },
    ];
    const unstagedDiff = await manager.getDiff(projectId, "src/App.tsx", {
      staged: false,
      files: modifiedFiles,
    });
    expect(unstagedDiff.oldContent).toContain("Hello");
    expect(unstagedDiff.newContent).toContain("Updated");
    expect(unstagedDiff.hunks.length).toBeGreaterThan(0);

    // Discard requires explicit confirmation
    await expect(
      manager.discardChanges(projectId, ["src/App.tsx"], false)
    ).rejects.toThrow(/confirmation/i);

    const discarded = await manager.discardChanges(projectId, ["src/App.tsx"], true);
    expect(discarded.status.clean).toBe(true);
    expect(discarded.files?.find((f) => f.path === "src/App.tsx")?.content).toContain("Hello");

    // Empty commit message or no staged files rejected
    await expect(manager.createCommit(projectId, "   ")).rejects.toThrow(/empty/i);
    await expect(manager.createCommit(projectId, "Nothing staged")).rejects.toThrow(/no staged/i);
  });

  it("supports branch lifecycle, dirty-tree protection, history pagination, compare, restore, and safe revert", async () => {
    const reposRoot = createTempDir("nova-git-branch-");
    const manager = new GitRepositoryManager({ reposRoot });
    const projectId = "proj-branch-1";

    await manager.initRepository(projectId, [
      { path: "index.ts", content: "export const v = 1;\n" },
    ]);
    await manager.stageAll(projectId);
    const c1 = await manager.createCommit(projectId, "Commit 1");

    // Create & switch to feature branch
    await manager.createBranch(projectId, "feat/v2", { checkout: true });
    await manager.stageFiles(projectId, ["index.ts"], [
      { path: "index.ts", content: "export const v = 2;\n" },
    ]);
    const c2 = await manager.createCommit(projectId, "Commit 2 on feat/v2");

    // Rename branch
    await manager.renameBranch(projectId, "feat/v2", "feat/version-2");
    const branches = await manager.listBranches(projectId);
    expect(branches.some((b) => b.name === "feat/version-2" && b.current)).toBe(true);

    // Protect current branch from deletion
    await expect(manager.deleteBranch(projectId, "feat/version-2")).rejects.toThrow(/currently checked-out/i);

    // Dirty tree blocks non-forced branch switch
    await manager.getStatus(projectId, [
      { path: "index.ts", content: "export const v = 999;\n" },
    ]);
    await expect(manager.switchBranch(projectId, "main")).rejects.toThrow(/uncommitted changes/i);

    // Force switch to main restores main's working tree files
    const switched = await manager.switchBranch(projectId, "main", { force: true });
    expect(switched.status.branch).toBe("main");
    expect(switched.files?.find((f) => f.path === "index.ts")?.content).toBe("export const v = 1;\n");

    // Switch back to feat/version-2 and test history, detail, compare, restore, and revert
    await manager.switchBranch(projectId, "feat/version-2");
    const page1 = await manager.getCommitHistory(projectId, { limit: 1, skip: 0 });
    expect(page1.commits).toHaveLength(1);
    expect(page1.hasMore).toBe(true);
    expect(page1.commits[0]?.sha).toBe(c2.commit.sha);

    const detail = await manager.getCommitDetail(projectId, c2.commit.sha);
    expect(detail.files.some((f) => f.path === "index.ts")).toBe(true);
    expect(detail.patch).toContain("+export const v = 2;");

    const cmp = await manager.compareCommits(projectId, c1.commit.sha, c2.commit.sha);
    expect(cmp.files.some((f) => f.path === "index.ts")).toBe(true);

    // Restore file from c1
    const restored = await manager.restoreFileFromCommit(projectId, c1.commit.sha, "index.ts");
    expect(restored.files?.find((f) => f.path === "index.ts")?.content).toBe("export const v = 1;\n");
    await manager.discardChanges(projectId, ["index.ts"], true);

    // Safe git revert of c2 creates a new commit reversing v=2 -> v=1
    const reverted = await manager.revertCommit(projectId, c2.commit.sha);
    expect(reverted.files?.find((f) => f.path === "index.ts")?.content).toBe("export const v = 1;\n");

    // Create branch from c1
    const fromCommit = await manager.createBranchFromCommit(projectId, c1.commit.sha, "hotfix/from-c1", true);
    expect(fromCommit.status.branch).toBe("hotfix/from-c1");

    // Delete branch safely
    await manager.deleteBranch(projectId, "feat/version-2", { force: true });
    const afterDelete = await manager.listBranches(projectId);
    expect(afterDelete.some((b) => b.name === "feat/version-2")).toBe(false);
  });

  it("executes real push, fetch, pull, divergence detection, and merge conflict resolution against a real local bare remote", async () => {
    const workspace = createTempDir("nova-git-remote-");
    const reposRoot = path.join(workspace, "repos");
    const bareRemote = path.join(workspace, "remote.git");
    const peerClone = path.join(workspace, "peer");
    mkdirSync(bareRemote, { recursive: true });
    runRawGit(bareRemote, ["init", "--bare", "-b", "main"]);

    const manager = new GitRepositoryManager({
      reposRoot,
      allowLocalRemotes: true,
      allowedLocalRoots: [workspace],
    });
    const projectId = "proj-remote-1";

    // Init, commit, add remote, push
    await manager.initRepository(projectId, [
      { path: "config.ts", content: "export const mode = 'initial';\n" },
    ]);
    await manager.stageAll(projectId);
    await manager.createCommit(projectId, "Initial commit");

    await manager.addRemote(projectId, "origin", bareRemote);
    const remotes = await manager.listRemotes(projectId);
    expect(remotes).toHaveLength(1);
    expect(remotes[0]?.name).toBe("origin");

    const push1 = await manager.pushRemote(projectId, "origin", "main");
    expect(push1.success).toBe(true);

    // Peer clones bare remote and pushes a conflicting change to config.ts
    runRawGit(workspace, ["clone", bareRemote, peerClone]);
    writeFileSync(path.join(peerClone, "config.ts"), "export const mode = 'remote-change';\n");
    runRawGit(peerClone, ["add", "config.ts"]);
    runRawGit(peerClone, ["commit", "-m", "Peer remote update"]);
    runRawGit(peerClone, ["push", "origin", "main"]);

    // Local repo commits a diverging change to config.ts
    await manager.stageFiles(projectId, ["config.ts"], [
      { path: "config.ts", content: "export const mode = 'local-change';\n" },
    ]);
    await manager.createCommit(projectId, "Local diverging update");

    // Push must fail cleanly with diverged: true (non-fast-forward)
    const rejectedPush = await manager.pushRemote(projectId, "origin", "main");
    expect(rejectedPush.success).toBe(false);
    expect(rejectedPush.diverged).toBe(true);

    // Fetch sees behind/ahead divergence
    const fetched = await manager.fetchRemote(projectId, "origin");
    expect(fetched.success).toBe(true);
    expect(fetched.diverged).toBe(true);
    expect(fetched.status.ahead).toBe(1);
    expect(fetched.status.behind).toBe(1);

    // Pull triggers a real merge conflict
    const pulled = await manager.pullRemote(projectId, "origin", "main");
    expect(pulled.success).toBe(false);
    expect(pulled.conflicted).toBe(true);
    expect(pulled.status.mergeInProgress).toBe(true);
    expect(pulled.status.conflicted.map((c) => c.path)).toContain("config.ts");

    // Inspect base/current/incoming conflict stages
    const conflicts = await manager.getConflicts(projectId);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.baseContent).toContain("initial");
    expect(conflicts[0]?.currentContent).toContain("local-change");
    expect(conflicts[0]?.incomingContent).toContain("remote-change");
    expect(conflicts[0]?.hasConflictMarkers).toBe(true);

    // Reject resolution if conflict markers remain
    await expect(
      manager.resolveConflict(
        projectId,
        "config.ts",
        "<<<<<<< HEAD\nlocal\n=======\nremote\n>>>>>>> main\n"
      )
    ).rejects.toThrow(/conflict marker/i);

    // Reject regular commit while unresolved conflicts remain
    await expect(
      manager.createCommit(projectId, "Attempt commit with conflict")
    ).rejects.toThrow(/unresolved/i);

    // Resolve conflict cleanly
    const resolved = await manager.resolveConflict(
      projectId,
      "config.ts",
      "export const mode = 'merged-local-and-remote';\n"
    );
    expect(resolved.status.conflicted).toHaveLength(0);

    // Verify pre-resolution backup was saved
    const backupDir = path.join(manager.getRepoDir(projectId), ".git", "nova-conflict-backups");
    expect(existsSync(backupDir)).toBe(true);
    expect(readdirSync(backupDir).length).toBeGreaterThan(0);

    // Complete merge requires explicit confirmation
    await expect(
      manager.completeMerge(projectId, "Merge remote main", false)
    ).rejects.toThrow(/confirmation/i);

    const merged = await manager.completeMerge(projectId, "Merge remote main", true);
    expect(merged.status.mergeInProgress).toBe(false);
    expect(merged.status.clean).toBe(true);

    // Push resolved merge cleanly to bare remote
    const push2 = await manager.pushRemote(projectId, "origin", "main");
    expect(push2.success).toBe(true);
  });

  it("serializes concurrent Git operations per project without index corruption", async () => {
    const reposRoot = createTempDir("nova-git-lock-");
    const manager = new GitRepositoryManager({ reposRoot });
    const projectId = "proj-lock-1";

    await manager.initRepository(projectId, [
      { path: "a.txt", content: "a\n" },
      { path: "b.txt", content: "b\n" },
      { path: "c.txt", content: "c\n" },
    ]);

    const results = await Promise.all([
      manager.stageFiles(projectId, ["a.txt"]),
      manager.stageFiles(projectId, ["b.txt"]),
      manager.stageFiles(projectId, ["c.txt"]),
      manager.getStatus(projectId),
    ]);

    expect(results).toHaveLength(4);
    const finalStatus = await manager.getStatus(projectId);
    expect(finalStatus.staged.map((s) => s.path).sort()).toEqual(["a.txt", "b.txt", "c.txt"]);
  });
});
