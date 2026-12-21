// @vitest-environment node
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { redactSecrets } from "../../gateway/env.js";
import { createZipBuffer, ZipSecurityError } from "../../gateway/export/zipArchive.js";
import { GitRepositoryManager } from "../../gateway/git/gitRepositoryManager.js";
import {
  GitValidationError,
  validateGitBranchName,
  validateGitRef,
  validateGitRelativePath,
  validateGitRemoteName,
  validateGitRemoteUrl,
} from "../../gateway/git/gitValidation.js";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Phase 9 — Git Security Boundaries & Repository Import", () => {
  it("blocks argument injection, path traversal, internal .git targeting, and unsafe remote URLs", async () => {
    expect(() => validateGitBranchName("--upload-pack=evil")).toThrow(GitValidationError);
    expect(() => validateGitBranchName("-D")).toThrow(GitValidationError);
    expect(() => validateGitRef("-c")).toThrow(GitValidationError);
    expect(() => validateGitRemoteName("--mirror")).toThrow(GitValidationError);

    expect(() => validateGitRelativePath("../outside.txt")).toThrow(GitValidationError);
    expect(() => validateGitRelativePath(".git/config")).toThrow(GitValidationError);
    expect(() => validateGitRelativePath(".git/hooks/pre-commit")).toThrow(GitValidationError);
    expect(() => validateGitRelativePath("src/a\0b.ts")).toThrow(GitValidationError);

    await expect(validateGitRemoteUrl("--upload-pack=sh")).rejects.toThrow(GitValidationError);
    await expect(validateGitRemoteUrl("ext::sh -c touch /tmp/pwn")).rejects.toThrow(GitValidationError);
    await expect(validateGitRemoteUrl("ssh://git@github.com/org/repo.git")).rejects.toThrow(GitValidationError);
    await expect(validateGitRemoteUrl("file:///etc/passwd")).rejects.toThrow(GitValidationError);
    await expect(
      validateGitRemoteUrl("https://user:secretpass@github.com/org/repo.git")
    ).rejects.toThrow(/Embedded credentials/i);
    await expect(
      validateGitRemoteUrl("https://127.0.0.1/internal/repo.git")
    ).rejects.toThrow(GitValidationError);
  });

  it("redacts GitHub tokens, Basic auth headers, and embedded URL credentials", () => {
    const raw =
      "fatal: unable to access https://alice:superSecret123@github.com/org/repo.git " +
      "Authorization: Basic dXNlcjpzZWNyZXQ= token=ghp_1234567890abcdefghij " +
      "pat=github_pat_11AAABBBCCCDDDEEEFFF";
    const redacted = redactSecrets(raw, { GITHUB_TOKEN: "ghp_1234567890abcdefghij" });
    expect(redacted).not.toContain("superSecret123");
    expect(redacted).not.toContain("dXNlcjpzZWNyZXQ=");
    expect(redacted).not.toContain("ghp_1234567890abcdefghij");
    expect(redacted).not.toContain("github_pat_11AAABBBCCCDDDEEEFFF");
    expect(redacted).toContain("[REDACTED]");
  });

  it("never executes imported Git hooks (core.hooksPath=/dev/null enforced)", async () => {
    const workspace = createTempDir("nova-git-hook-");
    const reposRoot = path.join(workspace, "repos");
    const sourceRepo = path.join(workspace, "source-repo");
    const markerFile = path.join(workspace, "HOOK_EXECUTED_MARKER");
    mkdirSync(sourceRepo, { recursive: true });

    execFileSync("git", ["init", "-b", "main"], { cwd: sourceRepo });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: sourceRepo });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: sourceRepo });
    writeFileSync(path.join(sourceRepo, "index.ts"), "export const x = 1;\n");
    writeFileSync(path.join(sourceRepo, ".env"), "SECRET_KEY=must-be-excluded\n");
    execFileSync("git", ["add", "index.ts"], { cwd: sourceRepo });
    execFileSync("git", ["commit", "-m", "Initial"], { cwd: sourceRepo });

    // Plant executable pre-commit and post-checkout hooks
    const hooksDir = path.join(sourceRepo, ".git", "hooks");
    mkdirSync(hooksDir, { recursive: true });
    const hookScript = `#!/bin/sh\ntouch "${markerFile}"\nexit 0\n`;
    for (const hookName of ["pre-commit", "post-checkout", "post-commit"]) {
      const p = path.join(hooksDir, hookName);
      writeFileSync(p, hookScript, "utf8");
      chmodSync(p, 0o755);
    }

    // Also plant a symlink pointing outside sourceRepo
    const outsideFile = path.join(workspace, "outside-secret.txt");
    writeFileSync(outsideFile, "TOP SECRET");
    symlinkSync(outsideFile, path.join(sourceRepo, "leak.txt"));

    const manager = new GitRepositoryManager({
      reposRoot,
      allowedLocalRoots: [workspace],
    });
    const imported = await manager.importFromLocalPath("proj-hook-test", sourceRepo, "Hook Test");

    expect(imported.hasGitHistory).toBe(true);
    expect(imported.files.some((f) => f.path === "index.ts")).toBe(true);
    // Secret .env and outside symlink must be excluded
    expect(imported.files.some((f) => f.path === ".env")).toBe(false);
    expect(imported.files.some((f) => f.path === "leak.txt")).toBe(false);
    expect(imported.excludedFiles.some((e) => e.path === ".env")).toBe(true);
    expect(imported.excludedFiles.some((e) => e.path === "leak.txt")).toBe(true);

    // Run commit and branch checkout via manager — hooks MUST NOT execute
    await manager.stageFiles("proj-hook-test", ["index.ts"], [
      { path: "index.ts", content: "export const x = 2;\n" },
    ]);
    await manager.createCommit("proj-hook-test", "Second commit after import");
    await manager.createBranch("proj-hook-test", "feat/safe", { checkout: true });

    expect(existsSync(markerFile)).toBe(false);
  });

  it("imports valid ZIP archives with runtime detection and rejects malicious traversal ZIPs", async () => {
    const workspace = createTempDir("nova-git-zip-");
    const manager = new GitRepositoryManager({ reposRoot: path.join(workspace, "repos") });

    const validZip = createZipBuffer([
      {
        path: "my-app-main/package.json",
        data: Buffer.from(
          JSON.stringify({
            name: "my-app",
            dependencies: { react: "^19.0.0", vite: "^6.0.0" },
          })
        ),
      },
      {
        path: "my-app-main/index.html",
        data: Buffer.from("<!doctype html><html><body><div id='root'></div></body></html>"),
      },
      {
        path: "my-app-main/src/main.tsx",
        data: Buffer.from("console.log('hi');\n"),
      },
    ]);

    const imported = await manager.importFromZip(
      "proj-zip-1",
      validZip.toString("base64"),
      "Zip App"
    );
    expect(imported.projectName).toBe("Zip App");
    expect(imported.detectedRuntime).toBe("vite-react");
    expect(imported.files.some((f) => f.path === "src/main.tsx")).toBe(true);

    // Malicious ZIP crafted with raw ../ traversal entry
    const maliciousZip = createZipBuffer([
      { path: "safe.txt", data: Buffer.from("ok") },
    ]);
    // Corrupt filename bytes in place to "../evil.txt" (same length: 8 chars -> "../e.txt")
    const buf = Buffer.from(maliciousZip);
    const idx1 = buf.indexOf(Buffer.from("safe.txt"));
    const idx2 = buf.lastIndexOf(Buffer.from("safe.txt"));
    buf.write("../e.txt", idx1, "utf8");
    buf.write("../e.txt", idx2, "utf8");

    await expect(
      manager.importFromZip("proj-zip-evil", buf.toString("base64"), "Evil")
    ).rejects.toThrow(ZipSecurityError);
  });

  it("clones a real bare remote via importFromRemote with full history", async () => {
    const workspace = createTempDir("nova-git-clone-");
    const bareRemote = path.join(workspace, "remote.git");
    const seed = path.join(workspace, "seed");
    mkdirSync(bareRemote, { recursive: true });
    mkdirSync(seed, { recursive: true });

    execFileSync("git", ["init", "--bare", "-b", "main"], { cwd: bareRemote });
    execFileSync("git", ["init", "-b", "main"], { cwd: seed });
    execFileSync("git", ["config", "user.name", "Seed"], { cwd: seed });
    execFileSync("git", ["config", "user.email", "seed@example.com"], { cwd: seed });
    writeFileSync(path.join(seed, "index.html"), "<h1>Seeded</h1>");
    execFileSync("git", ["add", "."], { cwd: seed });
    execFileSync("git", ["commit", "-m", "Seed commit"], { cwd: seed });
    execFileSync("git", ["remote", "add", "origin", bareRemote], { cwd: seed });
    execFileSync("git", ["push", "-u", "origin", "main"], { cwd: seed });

    const manager = new GitRepositoryManager({
      reposRoot: path.join(workspace, "repos"),
      allowLocalRemotes: true,
      allowedLocalRoots: [workspace],
    });

    const cloned = await manager.importFromRemote("proj-cloned-1", bareRemote, {
      projectName: "Cloned Site",
    });
    expect(cloned.hasGitHistory).toBe(true);
    expect(cloned.branch).toBe("main");
    expect(cloned.files.some((f) => f.path === "index.html")).toBe(true);
    expect(cloned.status.lastCommit?.subject).toBe("Seed commit");
  });
});
