import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { classifyExcludedExportPath } from "../../src/core/export/contracts.js";
import type {
  GitAuthStatus,
  GitBranch,
  GitCommitCompareResult,
  GitCommitDetail,
  GitCommitFileStat,
  GitCommitResult,
  GitCommitSummary,
  GitConflictFile,
  GitDiffHunk,
  GitDiffResult,
  GitExcludedFileEntry,
  GitFileChange,
  GitFileSnapshot,
  GitFileStatusCode,
  GitHistoryPage,
  GitImportResult,
  GitLastCommit,
  GitMutationResult,
  GitRemote,
  GitRemoteOperationResult,
  GitStatus,
} from "../../src/core/git/contracts.js";
import { detectProjectRuntime } from "../../src/core/runtime/compatibility.js";
import { extractZipSafely } from "../export/zipArchive.js";
import type { DnsLookupFn } from "../ssrfGuard.js";
import {
  GitRunner,
  GitRunnerError,
  resolveServerGitToken,
} from "./gitRunner.js";
import {
  assertNoSymlinkEscape,
  assertPathInsideRoot,
  detectConflictMarkers,
  GitValidationError,
  sanitizeGitProjectId,
  validateCommitMessage,
  validateGitBranchName,
  validateGitRef,
  validateGitRelativePath,
  validateGitRemoteName,
  validateGitRemoteUrl,
} from "./gitValidation.js";

const MAX_IMPORT_FILES = 1500;
const MAX_SINGLE_FILE_BYTES = 1024 * 1024;
const MAX_TOTAL_IMPORT_BYTES = 25 * 1024 * 1024;
const MAX_DIFF_CONTENT_CHARS = 250_000;
const MAX_STATUS_ENTRIES = 2000;

export interface GitRepositoryManagerOptions {
  reposRoot?: string;
  env?: Record<string, string | undefined>;
  dnsLookup?: DnsLookupFn;
  allowLocalRemotes?: boolean;
  allowedLocalRoots?: readonly string[];
  runner?: GitRunner;
}

function isLikelyBinary(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 4096);
  for (let i = 0; i < sampleLen; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function generateDefaultGitignore(runtimeId: string): string {
  const lines = [
    "# Dependencies",
    "node_modules/",
    ".pnp/",
    "",
    "# Environment & Secrets",
    ".env",
    ".env.*",
    "!.env.example",
    "*.pem",
    "*.key",
    "",
    "# Build & Runtime Artifacts",
    "dist/",
    "dist-gateway/",
    "build/",
    ".nova-data/",
    "*.sqlite",
    "*.sqlite-wal",
    "*.sqlite-shm",
    "*.db",
    "",
    "# Logs & OS",
    "*.log",
    ".DS_Store",
    "Thumbs.db",
  ];
  if (runtimeId === "vite-react" || runtimeId === "fullstack-react-node") {
    lines.push(".vite/");
  }
  return lines.join("\n") + "\n";
}

function parseUnifiedDiffHunks(patch: string): GitDiffHunk[] {
  const hunks: GitDiffHunk[] = [];
  let current: GitDiffHunk | null = null;

  for (const line of patch.split(/\r?\n/)) {
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (match) {
      if (current) hunks.push(current);
      current = {
        header: line,
        oldStart: Number(match[1] ?? 0),
        oldLines: match[2] !== undefined ? Number(match[2]) : 1,
        newStart: Number(match[3] ?? 0),
        newLines: match[4] !== undefined ? Number(match[4]) : 1,
        lines: [],
      };
    } else if (current) {
      current.lines.push(line);
    }
  }
  if (current) hunks.push(current);
  return hunks;
}

function mapStatusCode(
  indexStatus: string,
  workTreeStatus: string,
  unmerged: boolean
): GitFileStatusCode {
  if (unmerged) return "U";
  if (indexStatus === "?" || workTreeStatus === "?") return "?";
  const primary =
    indexStatus !== "." && indexStatus !== " " ? indexStatus : workTreeStatus;
  if (
    primary === "A" ||
    primary === "D" ||
    primary === "R" ||
    primary === "C" ||
    primary === "M"
  ) {
    return primary;
  }
  return "M";
}

function detectFrameworkFromFiles(files: readonly GitFileSnapshot[]): {
  runtimeId: string;
  framework: string;
} {
  const detection = detectProjectRuntime(
    files.map((f) => ({ path: f.path, content: f.content }))
  );
  let framework = "TypeScript";
  if (detection.adapterId === "fullstack-react-node") {
    framework = "Full-Stack (React + Node API)";
  } else if (detection.adapterId === "vite-react") {
    framework = "React + Vite";
  } else if (detection.adapterId === "static-web") {
    framework = "HTML / CSS / JS";
  } else if (detection.adapterId === "node-api") {
    framework = "Node.js API";
  }
  return { runtimeId: detection.adapterId ?? "blank-ts", framework };
}

export class GitRepositoryManager {
  private readonly reposRoot: string;
  private readonly env: Record<string, string | undefined>;
  private readonly dnsLookup?: DnsLookupFn;
  private readonly allowLocalRemotes: boolean;
  private readonly allowedLocalRoots?: readonly string[];
  private readonly runner: GitRunner;
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(options: GitRepositoryManagerOptions = {}) {
    this.reposRoot = path.resolve(
      options.reposRoot ?? path.resolve(process.cwd(), ".nova-git-repos")
    );
    this.env = options.env ?? process.env;
    this.dnsLookup = options.dnsLookup;
    this.allowLocalRemotes =
      options.allowLocalRemotes ??
      this.env.NOVA_GIT_ALLOW_LOCAL_REMOTES === "1";
    this.allowedLocalRoots = options.allowedLocalRoots;
    this.runner = options.runner ?? new GitRunner();
    mkdirSync(this.reposRoot, { recursive: true });
  }

  public disposeAll(): void {
    this.runner.disposeAll();
  }

  public getAuthStatus(): GitAuthStatus {
    const { token, source } = resolveServerGitToken(this.env);
    return {
      hasServerGitToken: Boolean(token),
      tokenSource: source,
    };
  }

  public getRepoDir(projectId: string): string {
    const safeId = sanitizeGitProjectId(projectId);
    const dir = path.resolve(this.reposRoot, safeId);
    assertPathInsideRoot(this.reposRoot, dir);
    return dir;
  }

  private async withProjectLock<T>(
    projectId: string,
    operation: () => Promise<T>
  ): Promise<T> {
    const safeId = sanitizeGitProjectId(projectId);
    const prev = this.locks.get(safeId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prev.then(() => next);
    this.locks.set(safeId, chained);

    await prev;
    try {
      return await operation();
    } finally {
      release();
      if (this.locks.get(safeId) === chained) {
        this.locks.delete(safeId);
      }
    }
  }

  private isGitRepo(repoDir: string): boolean {
    return existsSync(path.join(repoDir, ".git"));
  }

  private assertInitialized(repoDir: string): void {
    if (!this.isGitRepo(repoDir)) {
      throw new GitValidationError(
        "Git repository is not initialized for this project. Initialize Git first.",
        "not-a-repo",
        400
      );
    }
  }

  private resolveAuthToken(explicitToken?: string | null): string | null {
    if (explicitToken && explicitToken.trim()) {
      return explicitToken.trim();
    }
    return resolveServerGitToken(this.env).token;
  }

  private async runGit(
    repoDir: string,
    args: readonly string[],
    options: {
      authToken?: string | null;
      signal?: AbortSignal;
      timeoutMs?: number;
      allowNonZeroExit?: boolean;
      maxOutputBytes?: number;
    } = {}
  ) {
    return this.runner.run({
      cwd: repoDir,
      args,
      env: this.env,
      authToken: options.authToken,
      signal: options.signal,
      timeoutMs: options.timeoutMs,
      allowNonZeroExit: options.allowNonZeroExit,
      maxOutputBytes: options.maxOutputBytes,
    });
  }

  private async ensureLocalAuthorConfigured(
    repoDir: string,
    authorName?: string,
    authorEmail?: string
  ): Promise<void> {
    const existingName = await this.runGit(
      repoDir,
      ["config", "--local", "--get", "user.name"],
      { allowNonZeroExit: true }
    );
    if (authorName?.trim()) {
      await this.runGit(repoDir, [
        "config",
        "--local",
        "user.name",
        authorName.trim(),
      ]);
    } else if (!existingName.stdout.trim()) {
      await this.runGit(repoDir, [
        "config",
        "--local",
        "user.name",
        "NOVA Builder User",
      ]);
    }

    const existingEmail = await this.runGit(
      repoDir,
      ["config", "--local", "--get", "user.email"],
      { allowNonZeroExit: true }
    );
    if (authorEmail?.trim()) {
      await this.runGit(repoDir, [
        "config",
        "--local",
        "user.email",
        authorEmail.trim(),
      ]);
    } else if (!existingEmail.stdout.trim()) {
      await this.runGit(repoDir, [
        "config",
        "--local",
        "user.email",
        "developer@nova-builder.local",
      ]);
    }
  }

  private syncWorkspaceFilesIntoRepo(
    repoDir: string,
    files: readonly GitFileSnapshot[]
  ): void {
    mkdirSync(repoDir, { recursive: true });
    const incomingPaths = new Set<string>();

    for (const file of files) {
      const rel = validateGitRelativePath(file.path);
      incomingPaths.add(rel);
      const target = assertNoSymlinkEscape(repoDir, rel);
      mkdirSync(path.dirname(target), { recursive: true });
      if (existsSync(target) && statSync(target).isFile()) {
        const existing = readFileSync(target, "utf8");
        if (existing === file.content) continue;
      }
      writeFileSync(target, file.content, "utf8");
    }

    const walkAndPrune = (currentDir: string, relPrefix: string) => {
      for (const entry of readdirSync(currentDir)) {
        if (
          entry === ".git" ||
          entry === "node_modules" ||
          entry === ".nova-data"
        ) {
          continue;
        }
        const abs = path.join(currentDir, entry);
        const rel = relPrefix ? `${relPrefix}/${entry}` : entry;
        const st = lstatSync(abs);
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) {
          walkAndPrune(abs, rel);
          try {
            if (readdirSync(abs).length === 0) {
              rmSync(abs, { recursive: true, force: true });
            }
          } catch {
            // best effort
          }
        } else if (st.isFile()) {
          if (rel === ".gitignore" && !incomingPaths.has(".gitignore")) {
            continue;
          }
          if (!incomingPaths.has(rel)) {
            unlinkSync(abs);
          }
        }
      }
    };

    walkAndPrune(repoDir, "");
  }

  private readWorkingTreeFiles(repoDir: string): {
    files: GitFileSnapshot[];
    excludedFiles: GitExcludedFileEntry[];
    truncated: boolean;
  } {
    const files: GitFileSnapshot[] = [];
    const excludedFiles: GitExcludedFileEntry[] = [];
    let totalBytes = 0;
    let truncated = false;

    const walk = (currentDir: string, relPrefix: string) => {
      if (truncated) return;
      const entries = readdirSync(currentDir).sort((a, b) => a.localeCompare(b));
      for (const entry of entries) {
        if (truncated) return;
        if (entry === ".git") continue;

        const abs = path.join(currentDir, entry);
        const rel = relPrefix ? `${relPrefix}/${entry}` : entry;
        const st = lstatSync(abs);

        if (st.isSymbolicLink()) {
          excludedFiles.push({ path: rel, reason: "symlink-blocked" });
          continue;
        }

        const excluded = classifyExcludedExportPath(rel);
        if (excluded) {
          excludedFiles.push({ path: rel, reason: excluded });
          continue;
        }

        if (st.isDirectory()) {
          if (
            entry === "node_modules" ||
            entry === "dist" ||
            entry === "dist-gateway" ||
            entry === ".nova-data"
          ) {
            excludedFiles.push({ path: rel, reason: "build-or-dependency-dir" });
            continue;
          }
          walk(abs, rel);
        } else if (st.isFile()) {
          if (files.length >= MAX_IMPORT_FILES) {
            truncated = true;
            return;
          }
          if (st.size > MAX_SINGLE_FILE_BYTES) {
            excludedFiles.push({ path: rel, reason: "file-too-large" });
            continue;
          }
          if (totalBytes + st.size > MAX_TOTAL_IMPORT_BYTES) {
            truncated = true;
            return;
          }
          const buf = readFileSync(abs);
          if (isLikelyBinary(buf)) {
            excludedFiles.push({ path: rel, reason: "binary-file" });
            continue;
          }
          totalBytes += buf.length;
          files.push({ path: rel, content: buf.toString("utf8") });
        }
      }
    };

    if (existsSync(repoDir)) {
      walk(repoDir, "");
    }

    return { files, excludedFiles, truncated };
  }

  private async hasHeadCommit(repoDir: string): Promise<boolean> {
    const res = await this.runGit(repoDir, ["rev-parse", "--verify", "HEAD"], {
      allowNonZeroExit: true,
    });
    return res.exitCode === 0;
  }

  private async getLastCommit(repoDir: string): Promise<GitLastCommit | null> {
    const res = await this.runGit(
      repoDir,
      ["log", "-1", "--format=%H%x1f%h%x1f%s%x1f%an%x1f%ae%x1f%aI"],
      { allowNonZeroExit: true }
    );
    if (res.exitCode !== 0 || !res.stdout.trim()) return null;
    const parts = res.stdout.trim().split("\x1f");
    if (parts.length < 6) return null;
    return {
      sha: parts[0] ?? "",
      shortSha: parts[1] ?? "",
      subject: parts[2] ?? "",
      authorName: parts[3] ?? "",
      authorEmail: parts[4] ?? "",
      committedAt: parts[5] ?? "",
    };
  }

  private async readStatusInternal(repoDir: string): Promise<GitStatus> {
    if (!this.isGitRepo(repoDir)) {
      return {
        initialized: false,
        branch: "",
        detachedHead: false,
        upstream: null,
        ahead: 0,
        behind: 0,
        mergeInProgress: false,
        clean: true,
        staged: [],
        unstaged: [],
        untracked: [],
        conflicted: [],
        lastCommit: null,
      };
    }

    const res = await this.runGit(repoDir, [
      "status",
      "--porcelain=v2",
      "--branch",
      "-z",
      "--untracked-files=all",
    ]);

    let branch = "main";
    let detachedHead = false;
    let upstream: string | null = null;
    let ahead = 0;
    let behind = 0;
    const staged: GitFileChange[] = [];
    const unstaged: GitFileChange[] = [];
    const untracked: GitFileChange[] = [];
    const conflicted: GitFileChange[] = [];
    let truncated = res.truncated;

    const tokens = res.stdout.split("\0");
    let i = 0;
    let entryCount = 0;

    while (i < tokens.length) {
      const token = tokens[i];
      i += 1;
      if (!token) continue;

      if (token.startsWith("# branch.head ")) {
        const val = token.slice("# branch.head ".length).trim();
        if (val === "(detached)") {
          detachedHead = true;
          branch = "HEAD (detached)";
        } else {
          branch = val;
        }
        continue;
      }
      if (token.startsWith("# branch.upstream ")) {
        upstream = token.slice("# branch.upstream ".length).trim() || null;
        continue;
      }
      if (token.startsWith("# branch.ab ")) {
        const match = /\+(\d+)\s+-(\d+)/.exec(token);
        if (match) {
          ahead = Number(match[1] ?? 0);
          behind = Number(match[2] ?? 0);
        }
        continue;
      }
      if (token.startsWith("#")) continue;

      if (entryCount >= MAX_STATUS_ENTRIES) {
        truncated = true;
        break;
      }
      entryCount += 1;

      if (token.startsWith("? ")) {
        const filePath = token.slice(2);
        untracked.push({
          path: filePath,
          indexStatus: "?",
          workTreeStatus: "?",
          code: "?",
          staged: false,
          unstaged: false,
          untracked: true,
          conflicted: false,
        });
        continue;
      }

      if (token.startsWith("1 ")) {
        const parts = token.split(" ");
        const xy = parts[1] ?? "..";
        const filePath = parts.slice(8).join(" ");
        const x = xy[0] ?? ".";
        const y = xy[1] ?? ".";
        const isStaged = x !== ".";
        const isUnstaged = y !== ".";
        if (isStaged) {
          staged.push({
            path: filePath,
            indexStatus: x,
            workTreeStatus: y,
            code: mapStatusCode(x, ".", false),
            staged: true,
            unstaged: isUnstaged,
            untracked: false,
            conflicted: false,
          });
        }
        if (isUnstaged) {
          unstaged.push({
            path: filePath,
            indexStatus: x,
            workTreeStatus: y,
            code: mapStatusCode(".", y, false),
            staged: isStaged,
            unstaged: true,
            untracked: false,
            conflicted: false,
          });
        }
        continue;
      }

      if (token.startsWith("2 ")) {
        const parts = token.split(" ");
        const xy = parts[1] ?? "..";
        const filePath = parts.slice(9).join(" ");
        const originalPath = tokens[i] ?? undefined;
        i += 1;
        const x = xy[0] ?? ".";
        const y = xy[1] ?? ".";
        const isStaged = x !== ".";
        const isUnstaged = y !== ".";
        if (isStaged) {
          staged.push({
            path: filePath,
            originalPath,
            indexStatus: x,
            workTreeStatus: y,
            code: mapStatusCode(x, ".", false),
            staged: true,
            unstaged: isUnstaged,
            untracked: false,
            conflicted: false,
          });
        }
        if (isUnstaged) {
          unstaged.push({
            path: filePath,
            originalPath,
            indexStatus: x,
            workTreeStatus: y,
            code: mapStatusCode(".", y, false),
            staged: isStaged,
            unstaged: true,
            untracked: false,
            conflicted: false,
          });
        }
        continue;
      }

      if (token.startsWith("u ")) {
        const parts = token.split(" ");
        const xy = parts[1] ?? "UU";
        const filePath = parts.slice(10).join(" ");
        conflicted.push({
          path: filePath,
          indexStatus: xy[0] ?? "U",
          workTreeStatus: xy[1] ?? "U",
          code: "U",
          staged: false,
          unstaged: true,
          untracked: false,
          conflicted: true,
        });
      }
    }

    const mergeInProgress = existsSync(path.join(repoDir, ".git", "MERGE_HEAD"));
    const lastCommit = await this.getLastCommit(repoDir);
    const clean =
      staged.length === 0 &&
      unstaged.length === 0 &&
      untracked.length === 0 &&
      conflicted.length === 0;

    return {
      initialized: true,
      branch,
      detachedHead,
      upstream,
      ahead,
      behind,
      mergeInProgress,
      clean,
      staged,
      unstaged,
      untracked,
      conflicted,
      lastCommit,
      truncated,
    };
  }

  public async initRepository(
    projectId: string,
    files: readonly GitFileSnapshot[],
    options: { defaultBranch?: string; authorName?: string; authorEmail?: string } = {}
  ): Promise<GitMutationResult> {
    return this.withProjectLock(projectId, async () => {
      const repoDir = this.getRepoDir(projectId);
      const branch = validateGitBranchName(options.defaultBranch ?? "main");
      mkdirSync(repoDir, { recursive: true });

      const alreadyInitialized = this.isGitRepo(repoDir);
      if (files.length > 0) {
        this.syncWorkspaceFilesIntoRepo(repoDir, files);
      }

      if (alreadyInitialized) {
        await this.ensureLocalAuthorConfigured(
          repoDir,
          options.authorName,
          options.authorEmail
        );
        const status = await this.readStatusInternal(repoDir);
        const snapshot = this.readWorkingTreeFiles(repoDir);
        return {
          status,
          files: snapshot.files,
          message:
            "Existing Git repository detected and preserved without overwriting.",
        };
      }

      await this.runGit(repoDir, ["init", "-b", branch]);
      await this.ensureLocalAuthorConfigured(
        repoDir,
        options.authorName,
        options.authorEmail
      );

      const gitignorePath = path.join(repoDir, ".gitignore");
      let createdGitignore = false;
      if (!existsSync(gitignorePath)) {
        const { runtimeId } = detectFrameworkFromFiles(files);
        writeFileSync(gitignorePath, generateDefaultGitignore(runtimeId), "utf8");
        createdGitignore = true;
      }

      const status = await this.readStatusInternal(repoDir);
      const snapshot = this.readWorkingTreeFiles(repoDir);
      return {
        status,
        files: snapshot.files,
        message: createdGitignore
          ? `Initialized Git repository on branch "${branch}" and generated .gitignore.`
          : `Initialized Git repository on branch "${branch}".`,
      };
    });
  }

  public async getStatus(
    projectId: string,
    files?: readonly GitFileSnapshot[]
  ): Promise<GitStatus> {
    return this.withProjectLock(projectId, async () => {
      const repoDir = this.getRepoDir(projectId);
      if (!this.isGitRepo(repoDir)) {
        return this.readStatusInternal(repoDir);
      }
      if (files && files.length > 0) {
        const mergeInProgress = existsSync(path.join(repoDir, ".git", "MERGE_HEAD"));
        if (!mergeInProgress) {
          this.syncWorkspaceFilesIntoRepo(repoDir, files);
        }
      }
      return this.readStatusInternal(repoDir);
    });
  }

  public async getDiff(
    projectId: string,
    rawPath: string,
    options: { staged?: boolean; files?: readonly GitFileSnapshot[] } = {}
  ): Promise<GitDiffResult> {
    return this.withProjectLock(projectId, async () => {
      const repoDir = this.getRepoDir(projectId);
      this.assertInitialized(repoDir);
      const relPath = validateGitRelativePath(rawPath);

      if (options.files && options.files.length > 0) {
        const mergeInProgress = existsSync(path.join(repoDir, ".git", "MERGE_HEAD"));
        if (!mergeInProgress) {
          this.syncWorkspaceFilesIntoRepo(repoDir, options.files);
        }
      }

      const staged = Boolean(options.staged);
      const diffArgs = staged
        ? ["diff", "--cached", "--no-color", "--", relPath]
        : ["diff", "--no-color", "--", relPath];
      const diffRes = await this.runGit(repoDir, diffArgs, {
        allowNonZeroExit: true,
      });

      const hasHead = await this.hasHeadCommit(repoDir);
      let oldContent: string | null = null;
      let newContent: string | null = null;

      if (staged) {
        if (hasHead) {
          const headRes = await this.runGit(repoDir, ["show", `HEAD:${relPath}`], {
            allowNonZeroExit: true,
          });
          if (headRes.exitCode === 0) oldContent = headRes.stdout;
        }
        const indexRes = await this.runGit(repoDir, ["show", `:0:${relPath}`], {
          allowNonZeroExit: true,
        });
        if (indexRes.exitCode === 0) newContent = indexRes.stdout;
      } else {
        const indexRes = await this.runGit(repoDir, ["show", `:0:${relPath}`], {
          allowNonZeroExit: true,
        });
        if (indexRes.exitCode === 0) {
          oldContent = indexRes.stdout;
        } else if (hasHead) {
          const headRes = await this.runGit(repoDir, ["show", `HEAD:${relPath}`], {
            allowNonZeroExit: true,
          });
          if (headRes.exitCode === 0) oldContent = headRes.stdout;
        }
        const abs = assertNoSymlinkEscape(repoDir, relPath);
        if (existsSync(abs) && statSync(abs).isFile()) {
          const buf = readFileSync(abs);
          if (!isLikelyBinary(buf)) {
            newContent = buf.toString("utf8");
          }
        }
      }

      let truncated = diffRes.truncated;
      if (oldContent && oldContent.length > MAX_DIFF_CONTENT_CHARS) {
        oldContent = oldContent.slice(0, MAX_DIFF_CONTENT_CHARS);
        truncated = true;
      }
      if (newContent && newContent.length > MAX_DIFF_CONTENT_CHARS) {
        newContent = newContent.slice(0, MAX_DIFF_CONTENT_CHARS);
        truncated = true;
      }

      const binary = diffRes.stdout.includes("Binary files ");
      const hunks = parseUnifiedDiffHunks(diffRes.stdout);

      return {
        path: relPath,
        staged,
        binary,
        truncated,
        oldContent,
        newContent,
        patch: diffRes.stdout,
        hunks,
      };
    });
  }

  public async stageFiles(
    projectId: string,
    rawPaths: readonly string[],
    files?: readonly GitFileSnapshot[]
  ): Promise<GitMutationResult> {
    return this.withProjectLock(projectId, async () => {
      const repoDir = this.getRepoDir(projectId);
      this.assertInitialized(repoDir);
      if (files && files.length > 0) {
        this.syncWorkspaceFilesIntoRepo(repoDir, files);
      }
      const paths = rawPaths.map(validateGitRelativePath);
      if (paths.length === 0) {
        throw new GitValidationError(
          "Provide at least one file path to stage.",
          "invalid-ref",
          400
        );
      }
      await this.runGit(repoDir, ["add", "--", ...paths]);
      const status = await this.readStatusInternal(repoDir);
      return {
        status,
        message: `Staged ${paths.length} file${paths.length === 1 ? "" : "s"}.`,
      };
    });
  }

  public async unstageFiles(
    projectId: string,
    rawPaths: readonly string[],
    files?: readonly GitFileSnapshot[]
  ): Promise<GitMutationResult> {
    return this.withProjectLock(projectId, async () => {
      const repoDir = this.getRepoDir(projectId);
      this.assertInitialized(repoDir);
      if (files && files.length > 0) {
        this.syncWorkspaceFilesIntoRepo(repoDir, files);
      }
      const paths = rawPaths.map(validateGitRelativePath);
      if (paths.length === 0) {
        throw new GitValidationError(
          "Provide at least one file path to unstage.",
          "invalid-ref",
          400
        );
      }
      const hasHead = await this.hasHeadCommit(repoDir);
      if (hasHead) {
        await this.runGit(repoDir, ["reset", "HEAD", "--", ...paths]);
      } else {
        await this.runGit(repoDir, ["rm", "--cached", "--", ...paths]);
      }
      const status = await this.readStatusInternal(repoDir);
      return {
        status,
        message: `Unstaged ${paths.length} file${paths.length === 1 ? "" : "s"}.`,
      };
    });
  }

  public async stageAll(
    projectId: string,
    files?: readonly GitFileSnapshot[]
  ): Promise<GitMutationResult> {
    return this.withProjectLock(projectId, async () => {
      const repoDir = this.getRepoDir(projectId);
      this.assertInitialized(repoDir);
      if (files && files.length > 0) {
        this.syncWorkspaceFilesIntoRepo(repoDir, files);
      }
      await this.runGit(repoDir, ["add", "-A"]);
      const status = await this.readStatusInternal(repoDir);
      return { status, message: "Staged all changes." };
    });
  }

  public async unstageAll(
    projectId: string,
    files?: readonly GitFileSnapshot[]
  ): Promise<GitMutationResult> {
    return this.withProjectLock(projectId, async () => {
      const repoDir = this.getRepoDir(projectId);
      this.assertInitialized(repoDir);
      if (files && files.length > 0) {
        this.syncWorkspaceFilesIntoRepo(repoDir, files);
      }
      const hasHead = await this.hasHeadCommit(repoDir);
      if (hasHead) {
        await this.runGit(repoDir, ["reset", "HEAD"]);
      } else {
        await this.runGit(repoDir, [
          "rm",
          "--cached",
          "-r",
          "--ignore-unmatch",
          ".",
        ]);
      }
      const status = await this.readStatusInternal(repoDir);
      return { status, message: "Unstaged all changes." };
    });
  }

  public async discardChanges(
    projectId: string,
    rawPaths: readonly string[],
    confirmed: boolean,
    files?: readonly GitFileSnapshot[]
  ): Promise<GitMutationResult> {
    return this.withProjectLock(projectId, async () => {
      if (!confirmed) {
        throw new GitValidationError(
          "Discarding working tree changes requires explicit confirmation.",
          "security",
          400
        );
      }
      const repoDir = this.getRepoDir(projectId);
      this.assertInitialized(repoDir);
      if (files && files.length > 0) {
        this.syncWorkspaceFilesIntoRepo(repoDir, files);
      }

      const paths = rawPaths.map(validateGitRelativePath);
      if (paths.length === 0) {
        throw new GitValidationError(
          "Provide at least one file path to discard.",
          "invalid-ref",
          400
        );
      }

      const statusBefore = await this.readStatusInternal(repoDir);
      const untrackedSet = new Set(statusBefore.untracked.map((u) => u.path));

      const trackedPaths: string[] = [];
      for (const rel of paths) {
        if (untrackedSet.has(rel)) {
          const abs = assertNoSymlinkEscape(repoDir, rel);
          if (existsSync(abs) && statSync(abs).isFile()) {
            unlinkSync(abs);
          }
        } else {
          trackedPaths.push(rel);
        }
      }

      if (trackedPaths.length > 0) {
        await this.runGit(repoDir, ["checkout", "--", ...trackedPaths]);
      }

      const status = await this.readStatusInternal(repoDir);
      const snapshot = this.readWorkingTreeFiles(repoDir);
      return {
        status,
        files: snapshot.files,
        message: `Discarded changes in ${paths.length} file${paths.length === 1 ? "" : "s"}.`,
      };
    });
  }

  public async createCommit(
    projectId: string,
    rawMessage: string,
    options: {
      authorName?: string;
      authorEmail?: string;
      files?: readonly GitFileSnapshot[];
    } = {}
  ): Promise<GitCommitResult> {
    return this.withProjectLock(projectId, async () => {
      const repoDir = this.getRepoDir(projectId);
      this.assertInitialized(repoDir);
      const message = validateCommitMessage(rawMessage);

      if (options.files && options.files.length > 0) {
        const mergeInProgress = existsSync(path.join(repoDir, ".git", "MERGE_HEAD"));
        if (!mergeInProgress) {
          this.syncWorkspaceFilesIntoRepo(repoDir, options.files);
        }
      }

      const statusBefore = await this.readStatusInternal(repoDir);
      if (statusBefore.conflicted.length > 0) {
        throw new GitValidationError(
          `Cannot commit while ${statusBefore.conflicted.length} merge conflict(s) remain unresolved.`,
          "conflict",
          409
        );
      }
      if (statusBefore.staged.length === 0) {
        throw new GitValidationError(
          "No staged changes to commit. Stage at least one file first.",
          "dirty-tree",
          400
        );
      }

      const stagedPaths = statusBefore.staged.map((s) => s.path);
      await this.ensureLocalAuthorConfigured(
        repoDir,
        options.authorName,
        options.authorEmail
      );

      await this.runGit(repoDir, ["commit", "-m", message]);

      const status = await this.readStatusInternal(repoDir);
      const commitRes = await this.runGit(repoDir, [
        "log",
        "-1",
        "--format=%H%x1f%h%x1f%s%x1f%b%x1f%an%x1f%ae%x1f%aI%x1f%P",
      ]);
      const parts = commitRes.stdout.trim().split("\x1f");
      const commit: GitCommitSummary = {
        sha: parts[0] ?? "",
        shortSha: parts[1] ?? "",
        subject: parts[2] ?? message,
        body: (parts[3] ?? "").trim(),
        authorName: parts[4] ?? "",
        authorEmail: parts[5] ?? "",
        committedAt: parts[6] ?? new Date().toISOString(),
        parents: (parts[7] ?? "").trim()
          ? (parts[7] ?? "").trim().split(" ")
          : [],
      };

      return {
        commit,
        changedFiles: stagedPaths,
        status,
        message: `Committed ${commit.shortSha}: ${commit.subject}`,
      };
    });
  }

  public async listBranches(projectId: string): Promise<GitBranch[]> {
    return this.withProjectLock(projectId, async () => {
      const repoDir = this.getRepoDir(projectId);
      this.assertInitialized(repoDir);

      const res = await this.runGit(repoDir, [
        "for-each-ref",
        "--sort=-committerdate",
        "--format=%(HEAD)%09%(refname:short)%09%(upstream:short)%09%(upstream:track)%09%(objectname:short)%09%(subject)",
        "refs/heads",
      ]);

      const branches: GitBranch[] = [];
      for (const line of res.stdout.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const parts = line.split("\t");
        const track = parts[3] ?? "";
        const aheadMatch = /ahead (\d+)/.exec(track);
        const behindMatch = /behind (\d+)/.exec(track);
        branches.push({
          current: parts[0] === "*",
          name: parts[1] ?? "",
          upstream: parts[2] ? parts[2] : null,
          ahead: aheadMatch ? Number(aheadMatch[1]) : 0,
          behind: behindMatch ? Number(behindMatch[1]) : 0,
          lastCommitSha: parts[4] ?? "",
          lastCommitSubject: parts[5] ?? "",
        });
      }
      return branches;
    });
  }

  public async createBranch(
    projectId: string,
    rawName: string,
    options: { startPoint?: string; checkout?: boolean } = {}
  ): Promise<GitMutationResult> {
    return this.withProjectLock(projectId, async () => {
      const repoDir = this.getRepoDir(projectId);
      this.assertInitialized(repoDir);
      const name = validateGitBranchName(rawName);
      const startPoint = options.startPoint
        ? validateGitRef(options.startPoint)
        : undefined;

      if (options.checkout) {
        const args = startPoint
          ? ["checkout", "-b", name, startPoint]
          : ["checkout", "-b", name];
        await this.runGit(repoDir, args);
      } else {
        const args = startPoint
          ? ["branch", "--", name, startPoint]
          : ["branch", "--", name];
        await this.runGit(repoDir, args);
      }

      const status = await this.readStatusInternal(repoDir);
      const files = options.checkout
        ? this.readWorkingTreeFiles(repoDir).files
        : undefined;

      return {
        status,
        files,
        message: options.checkout
          ? `Created and switched to branch "${name}".`
          : `Created branch "${name}".`,
      };
    });
  }

  public async renameBranch(
    projectId: string,
    rawOldName: string,
    rawNewName: string
  ): Promise<GitMutationResult> {
    return this.withProjectLock(projectId, async () => {
      const repoDir = this.getRepoDir(projectId);
      this.assertInitialized(repoDir);
      const oldName = validateGitBranchName(rawOldName);
      const newName = validateGitBranchName(rawNewName);

      await this.runGit(repoDir, ["branch", "-m", oldName, newName]);
      const status = await this.readStatusInternal(repoDir);
      return {
        status,
        message: `Renamed branch "${oldName}" to "${newName}".`,
      };
    });
  }

  public async switchBranch(
    projectId: string,
    rawName: string,
    options: { force?: boolean; files?: readonly GitFileSnapshot[] } = {}
  ): Promise<GitMutationResult> {
    return this.withProjectLock(projectId, async () => {
      const repoDir = this.getRepoDir(projectId);
      this.assertInitialized(repoDir);
      const name = validateGitBranchName(rawName);

      if (options.files && options.files.length > 0) {
        this.syncWorkspaceFilesIntoRepo(repoDir, options.files);
      }

      const statusBefore = await this.readStatusInternal(repoDir);
      if (statusBefore.mergeInProgress || statusBefore.conflicted.length > 0) {
        throw new GitValidationError(
          "Cannot switch branches while a merge is in progress. Resolve or abort the merge first.",
          "conflict",
          409
        );
      }

      const hasDirtyTracked =
        statusBefore.staged.length > 0 || statusBefore.unstaged.length > 0;
      if (hasDirtyTracked && !options.force) {
        throw new GitValidationError(
          "Working tree has uncommitted changes. Commit, discard, or confirm force switch before switching branches.",
          "dirty-tree",
          409
        );
      }

      const args = options.force ? ["checkout", "-f", name] : ["checkout", name];
      await this.runGit(repoDir, args);

      const status = await this.readStatusInternal(repoDir);
      const snapshot = this.readWorkingTreeFiles(repoDir);
      return {
        status,
        files: snapshot.files,
        message: `Switched to branch "${name}".`,
      };
    });
  }

  public async deleteBranch(
    projectId: string,
    rawName: string,
    options: { force?: boolean } = {}
  ): Promise<GitMutationResult> {
    return this.withProjectLock(projectId, async () => {
      const repoDir = this.getRepoDir(projectId);
      this.assertInitialized(repoDir);
      const name = validateGitBranchName(rawName);

      const statusBefore = await this.readStatusInternal(repoDir);
      if (statusBefore.branch === name) {
        throw new GitValidationError(
          `Cannot delete the currently checked-out branch "${name}". Switch to another branch first.`,
          "invalid-ref",
          400
        );
      }

      await this.runGit(repoDir, [
        "branch",
        options.force ? "-D" : "-d",
        "--",
        name,
      ]);
      const status = await this.readStatusInternal(repoDir);
      return {
        status,
        message: `Deleted branch "${name}".`,
      };
    });
  }

  public async getCommitHistory(
    projectId: string,
    options: { limit?: number; skip?: number; branch?: string } = {}
  ): Promise<GitHistoryPage> {
    return this.withProjectLock(projectId, async () => {
      const repoDir = this.getRepoDir(projectId);
      this.assertInitialized(repoDir);

      const limit = Math.max(1, Math.min(100, Math.floor(options.limit ?? 25)));
      const skip = Math.max(0, Math.floor(options.skip ?? 0));
      const hasHead = await this.hasHeadCommit(repoDir);
      if (!hasHead) {
        return { commits: [], hasMore: false, limit, skip };
      }

      const args = [
        "log",
        `--max-count=${limit + 1}`,
        `--skip=${skip}`,
        "--format=%H%x1f%h%x1f%s%x1f%b%x1f%an%x1f%ae%x1f%aI%x1f%P%x1e",
      ];
      if (options.branch) {
        args.push(validateGitRef(options.branch));
      }

      const res = await this.runGit(repoDir, args, { allowNonZeroExit: true });
      if (res.exitCode !== 0) {
        return { commits: [], hasMore: false, limit, skip };
      }

      const rawRecords = res.stdout
        .split("\x1e")
        .map((r) => r.trim())
        .filter(Boolean);

      const hasMore = rawRecords.length > limit;
      const sliced = rawRecords.slice(0, limit);
      const commits: GitCommitSummary[] = sliced.map((record) => {
        const parts = record.split("\x1f");
        return {
          sha: parts[0] ?? "",
          shortSha: parts[1] ?? "",
          subject: parts[2] ?? "",
          body: (parts[3] ?? "").trim(),
          authorName: parts[4] ?? "",
          authorEmail: parts[5] ?? "",
          committedAt: parts[6] ?? "",
          parents: (parts[7] ?? "").trim()
            ? (parts[7] ?? "").trim().split(" ")
            : [],
        };
      });

      return { commits, hasMore, limit, skip };
    });
  }

  public async getCommitDetail(
    projectId: string,
    rawSha: string
  ): Promise<GitCommitDetail> {
    return this.withProjectLock(projectId, async () => {
      const repoDir = this.getRepoDir(projectId);
      this.assertInitialized(repoDir);
      const sha = validateGitRef(rawSha);

      const metaRes = await this.runGit(repoDir, [
        "show",
        "--no-patch",
        "--format=%H%x1f%h%x1f%s%x1f%b%x1f%an%x1f%ae%x1f%aI%x1f%P",
        sha,
      ]);
      const parts = metaRes.stdout.trim().split("\x1f");

      const statusRes = await this.runGit(repoDir, [
        "diff-tree",
        "--no-commit-id",
        "--name-status",
        "-r",
        "--root",
        sha,
      ]);
      const statusMap = new Map<string, string>();
      for (const line of statusRes.stdout.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const cols = line.split("\t");
        const st = cols[0] ?? "M";
        const filePath = cols[cols.length - 1] ?? "";
        if (filePath) statusMap.set(filePath, st);
      }

      const numstatRes = await this.runGit(repoDir, [
        "diff-tree",
        "--no-commit-id",
        "--numstat",
        "-r",
        "--root",
        sha,
      ]);
      const files: GitCommitFileStat[] = [];
      for (const line of numstatRes.stdout.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const cols = line.split("\t");
        const filePath = cols[2] ?? "";
        if (!filePath) continue;
        files.push({
          path: filePath,
          status: statusMap.get(filePath) ?? "M",
          additions: cols[0] === "-" ? 0 : Number(cols[0] ?? 0),
          deletions: cols[1] === "-" ? 0 : Number(cols[1] ?? 0),
        });
      }

      const patchRes = await this.runGit(
        repoDir,
        ["show", "--no-color", "--format=", sha],
        { maxOutputBytes: 512 * 1024 }
      );

      return {
        sha: parts[0] ?? sha,
        shortSha: parts[1] ?? sha.slice(0, 7),
        subject: parts[2] ?? "",
        body: (parts[3] ?? "").trim(),
        authorName: parts[4] ?? "",
        authorEmail: parts[5] ?? "",
        committedAt: parts[6] ?? "",
        parents: (parts[7] ?? "").trim()
          ? (parts[7] ?? "").trim().split(" ")
          : [],
        files,
        patch: patchRes.stdout,
        truncated: patchRes.truncated,
      };
    });
  }

  public async compareCommits(
    projectId: string,
    rawBase: string,
    rawHead: string
  ): Promise<GitCommitCompareResult> {
    return this.withProjectLock(projectId, async () => {
      const repoDir = this.getRepoDir(projectId);
      this.assertInitialized(repoDir);
      const baseSha = validateGitRef(rawBase);
      const headSha = validateGitRef(rawHead);

      const range = `${baseSha}..${headSha}`;
      const statusRes = await this.runGit(repoDir, [
        "diff",
        "--name-status",
        range,
      ]);
      const statusMap = new Map<string, string>();
      for (const line of statusRes.stdout.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const cols = line.split("\t");
        const st = cols[0] ?? "M";
        const filePath = cols[cols.length - 1] ?? "";
        if (filePath) statusMap.set(filePath, st);
      }

      const numstatRes = await this.runGit(repoDir, [
        "diff",
        "--numstat",
        range,
      ]);
      const files: GitCommitFileStat[] = [];
      for (const line of numstatRes.stdout.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const cols = line.split("\t");
        const filePath = cols[2] ?? "";
        if (!filePath) continue;
        files.push({
          path: filePath,
          status: statusMap.get(filePath) ?? "M",
          additions: cols[0] === "-" ? 0 : Number(cols[0] ?? 0),
          deletions: cols[1] === "-" ? 0 : Number(cols[1] ?? 0),
        });
      }

      const patchRes = await this.runGit(
        repoDir,
        ["diff", "--no-color", range],
        { maxOutputBytes: 512 * 1024 }
      );

      return {
        baseSha,
        headSha,
        files,
        patch: patchRes.stdout,
        truncated: patchRes.truncated,
      };
    });
  }

  public async restoreFileFromCommit(
    projectId: string,
    rawSha: string,
    rawPath: string
  ): Promise<GitMutationResult> {
    return this.withProjectLock(projectId, async () => {
      const repoDir = this.getRepoDir(projectId);
      this.assertInitialized(repoDir);
      const sha = validateGitRef(rawSha);
      const relPath = validateGitRelativePath(rawPath);

      await this.runGit(repoDir, ["checkout", sha, "--", relPath]);
      await this.runGit(repoDir, ["reset", "HEAD", "--", relPath], { allowNonZeroExit: true });
      const status = await this.readStatusInternal(repoDir);
      const snapshot = this.readWorkingTreeFiles(repoDir);

      return {
        status,
        files: snapshot.files,
        message: `Restored "${relPath}" from commit ${sha.slice(0, 7)}.`,
      };
    });
  }

  public async revertCommit(
    projectId: string,
    rawSha: string
  ): Promise<GitMutationResult> {
    return this.withProjectLock(projectId, async () => {
      const repoDir = this.getRepoDir(projectId);
      this.assertInitialized(repoDir);
      const sha = validateGitRef(rawSha);
      await this.ensureLocalAuthorConfigured(repoDir);

      const res = await this.runGit(repoDir, ["revert", "--no-edit", sha], {
        allowNonZeroExit: true,
      });

      const status = await this.readStatusInternal(repoDir);
      const snapshot = this.readWorkingTreeFiles(repoDir);

      if (res.exitCode !== 0) {
        if (status.conflicted.length > 0) {
          return {
            status,
            files: snapshot.files,
            message: `Revert of ${sha.slice(0, 7)} encountered merge conflicts. Resolve conflicts or abort.`,
            warnings: [res.stderr.trim() || "Merge conflict during revert."],
          };
        }
        throw new GitRunnerError(
          res.stderr.trim() || `Failed to revert commit ${sha}.`,
          "unknown",
          res.exitCode,
          res.stderr,
          res.stdout
        );
      }

      return {
        status,
        files: snapshot.files,
        message: `Safely reverted commit ${sha.slice(0, 7)} with a new revert commit.`,
      };
    });
  }

  public async createBranchFromCommit(
    projectId: string,
    rawSha: string,
    rawBranchName: string,
    checkout = true
  ): Promise<GitMutationResult> {
    return this.createBranch(projectId, rawBranchName, {
      startPoint: rawSha,
      checkout,
    });
  }

  public async listRemotes(projectId: string): Promise<GitRemote[]> {
    return this.withProjectLock(projectId, async () => {
      const repoDir = this.getRepoDir(projectId);
      this.assertInitialized(repoDir);

      const res = await this.runGit(repoDir, ["remote", "-v"]);
      const map = new Map<string, GitRemote>();
      for (const line of res.stdout.split(/\r?\n/)) {
        const match = /^(\S+)\s+(\S+)\s+\((fetch|push)\)$/.exec(line.trim());
        if (!match) continue;
        const name = match[1] ?? "";
        const url = match[2] ?? "";
        const kind = match[3] ?? "fetch";
        const existing = map.get(name) ?? { name, fetchUrl: url, pushUrl: url };
        if (kind === "fetch") existing.fetchUrl = url;
        else existing.pushUrl = url;
        map.set(name, existing);
      }
      return Array.from(map.values());
    });
  }

  public async addRemote(
    projectId: string,
    rawName: string,
    rawUrl: string
  ): Promise<GitMutationResult> {
    return this.withProjectLock(projectId, async () => {
      const repoDir = this.getRepoDir(projectId);
      this.assertInitialized(repoDir);
      const name = validateGitRemoteName(rawName);
      const url = await validateGitRemoteUrl(rawUrl, {
        allowLocalPath: this.allowLocalRemotes,
        allowedLocalRoots: this.allowedLocalRoots,
        dnsLookup: this.dnsLookup,
      });

      const existing = await this.runGit(repoDir, ["remote", "get-url", name], {
        allowNonZeroExit: true,
      });
      if (existing.exitCode === 0) {
        await this.runGit(repoDir, ["remote", "set-url", name, url]);
      } else {
        await this.runGit(repoDir, ["remote", "add", name, url]);
      }

      const status = await this.readStatusInternal(repoDir);
      return {
        status,
        message: `Configured remote "${name}" -> ${url}.`,
      };
    });
  }

  public async removeRemote(
    projectId: string,
    rawName: string
  ): Promise<GitMutationResult> {
    return this.withProjectLock(projectId, async () => {
      const repoDir = this.getRepoDir(projectId);
      this.assertInitialized(repoDir);
      const name = validateGitRemoteName(rawName);
      await this.runGit(repoDir, ["remote", "remove", name]);
      const status = await this.readStatusInternal(repoDir);
      return {
        status,
        message: `Removed remote "${name}".`,
      };
    });
  }

  public async fetchRemote(
    projectId: string,
    rawRemote = "origin",
    options: { authToken?: string | null; signal?: AbortSignal } = {}
  ): Promise<GitRemoteOperationResult> {
    return this.withProjectLock(projectId, async () => {
      const repoDir = this.getRepoDir(projectId);
      this.assertInitialized(repoDir);
      const remote = validateGitRemoteName(rawRemote);

      const urlRes = await this.runGit(repoDir, ["remote", "get-url", remote]);
      await validateGitRemoteUrl(urlRes.stdout.trim(), {
        allowLocalPath: this.allowLocalRemotes,
        allowedLocalRoots: this.allowedLocalRoots,
        dnsLookup: this.dnsLookup,
      });

      const token = this.resolveAuthToken(options.authToken);
      const res = await this.runGit(repoDir, ["fetch", "--prune", "--", remote], {
        authToken: token,
        signal: options.signal,
      });

      const status = await this.readStatusInternal(repoDir);
      return {
        operation: "fetch",
        remote,
        branch: status.branch,
        success: true,
        status,
        diverged: status.ahead > 0 && status.behind > 0,
        summary: res.stderr.trim() || `Fetched latest refs from "${remote}".`,
      };
    });
  }

  public async pullRemote(
    projectId: string,
    rawRemote = "origin",
    rawBranch?: string,
    options: { authToken?: string | null; signal?: AbortSignal } = {}
  ): Promise<GitRemoteOperationResult> {
    return this.withProjectLock(projectId, async () => {
      const repoDir = this.getRepoDir(projectId);
      this.assertInitialized(repoDir);
      const remote = validateGitRemoteName(rawRemote);
      await this.ensureLocalAuthorConfigured(repoDir);

      const urlRes = await this.runGit(repoDir, ["remote", "get-url", remote]);
      await validateGitRemoteUrl(urlRes.stdout.trim(), {
        allowLocalPath: this.allowLocalRemotes,
        allowedLocalRoots: this.allowedLocalRoots,
        dnsLookup: this.dnsLookup,
      });

      const statusBefore = await this.readStatusInternal(repoDir);
      const branch = rawBranch
        ? validateGitBranchName(rawBranch)
        : validateGitBranchName(statusBefore.branch);

      const token = this.resolveAuthToken(options.authToken);
      const res = await this.runGit(
        repoDir,
        ["pull", "--no-rebase", "--", remote, branch],
        {
          authToken: token,
          signal: options.signal,
          allowNonZeroExit: true,
        }
      );

      const status = await this.readStatusInternal(repoDir);
      const snapshot = this.readWorkingTreeFiles(repoDir);

      if (res.exitCode !== 0) {
        if (status.conflicted.length > 0 || status.mergeInProgress) {
          return {
            operation: "pull",
            remote,
            branch,
            success: false,
            conflicted: true,
            diverged: true,
            status,
            files: snapshot.files,
            summary: `Pull from "${remote}/${branch}" resulted in ${status.conflicted.length} merge conflict(s). Resolve them before committing.`,
            warnings: [res.stderr.trim() || res.stdout.trim()].filter(Boolean),
          };
        }
        throw new GitRunnerError(
          res.stderr.trim() || res.stdout.trim() || "Git pull failed.",
          res.stderr.toLowerCase().includes("authentication") ? "auth" : "network",
          res.exitCode,
          res.stderr,
          res.stdout
        );
      }

      return {
        operation: "pull",
        remote,
        branch,
        success: true,
        status,
        files: snapshot.files,
        summary:
          res.stdout.trim() ||
          `Pulled latest changes from "${remote}/${branch}".`,
      };
    });
  }

  public async pushRemote(
    projectId: string,
    rawRemote = "origin",
    rawBranch?: string,
    options: {
      setUpstream?: boolean;
      authToken?: string | null;
      signal?: AbortSignal;
    } = {}
  ): Promise<GitRemoteOperationResult> {
    return this.withProjectLock(projectId, async () => {
      const repoDir = this.getRepoDir(projectId);
      this.assertInitialized(repoDir);
      const remote = validateGitRemoteName(rawRemote);

      const urlRes = await this.runGit(repoDir, ["remote", "get-url", remote]);
      await validateGitRemoteUrl(urlRes.stdout.trim(), {
        allowLocalPath: this.allowLocalRemotes,
        allowedLocalRoots: this.allowedLocalRoots,
        dnsLookup: this.dnsLookup,
      });

      const statusBefore = await this.readStatusInternal(repoDir);
      if (statusBefore.conflicted.length > 0 || statusBefore.mergeInProgress) {
        throw new GitValidationError(
          "Cannot push while unresolved merge conflicts exist.",
          "conflict",
          409
        );
      }

      const branch = rawBranch
        ? validateGitBranchName(rawBranch)
        : validateGitBranchName(statusBefore.branch);

      const args = ["push"];
      if (options.setUpstream !== false) {
        args.push("-u");
      }
      args.push("--", remote, branch);

      const token = this.resolveAuthToken(options.authToken);
      const res = await this.runGit(repoDir, args, {
        authToken: token,
        signal: options.signal,
        allowNonZeroExit: true,
      });

      const status = await this.readStatusInternal(repoDir);

      if (res.exitCode !== 0) {
        const combined = `${res.stderr}\n${res.stdout}`.toLowerCase();
        const isDiverged =
          combined.includes("non-fast-forward") ||
          combined.includes("fetch first") ||
          combined.includes("rejected");
        if (isDiverged) {
          return {
            operation: "push",
            remote,
            branch,
            success: false,
            diverged: true,
            status,
            summary:
              "Push rejected because the remote branch has new commits (non-fast-forward). Fetch and pull first.",
            warnings: [res.stderr.trim()].filter(Boolean),
          };
        }
        throw new GitRunnerError(
          res.stderr.trim() || res.stdout.trim() || "Git push failed.",
          combined.includes("authentication") ||
            combined.includes("401") ||
            combined.includes("403")
            ? "auth"
            : "network",
          res.exitCode,
          res.stderr,
          res.stdout
        );
      }

      return {
        operation: "push",
        remote,
        branch,
        success: true,
        status,
        summary: res.stderr.trim() || `Pushed "${branch}" to "${remote}".`,
      };
    });
  }

  public async getConflicts(projectId: string): Promise<GitConflictFile[]> {
    return this.withProjectLock(projectId, async () => {
      const repoDir = this.getRepoDir(projectId);
      this.assertInitialized(repoDir);

      const unmergedRes = await this.runGit(repoDir, ["ls-files", "-u", "-z"]);
      const paths = new Set<string>();
      for (const entry of unmergedRes.stdout.split("\0")) {
        if (!entry) continue;
        const tabIdx = entry.indexOf("\t");
        if (tabIdx !== -1) {
          paths.add(entry.slice(tabIdx + 1));
        }
      }

      const conflicts: GitConflictFile[] = [];
      for (const relPath of Array.from(paths).sort()) {
        const safePath = validateGitRelativePath(relPath);
        const [baseRes, oursRes, theirsRes] = await Promise.all([
          this.runGit(repoDir, ["show", `:1:${safePath}`], {
            allowNonZeroExit: true,
          }),
          this.runGit(repoDir, ["show", `:2:${safePath}`], {
            allowNonZeroExit: true,
          }),
          this.runGit(repoDir, ["show", `:3:${safePath}`], {
            allowNonZeroExit: true,
          }),
        ]);

        const abs = assertNoSymlinkEscape(repoDir, safePath);
        const workingContent =
          existsSync(abs) && statSync(abs).isFile()
            ? readFileSync(abs, "utf8")
            : "";
        const markers = detectConflictMarkers(workingContent);

        conflicts.push({
          path: safePath,
          baseContent: baseRes.exitCode === 0 ? baseRes.stdout : null,
          currentContent: oursRes.exitCode === 0 ? oursRes.stdout : null,
          incomingContent: theirsRes.exitCode === 0 ? theirsRes.stdout : null,
          workingContent,
          hasConflictMarkers: markers.hasMarkers,
          markerCount: markers.count,
        });
      }

      return conflicts;
    });
  }

  public async resolveConflict(
    projectId: string,
    rawPath: string,
    resolvedContent: string
  ): Promise<GitMutationResult> {
    return this.withProjectLock(projectId, async () => {
      const repoDir = this.getRepoDir(projectId);
      this.assertInitialized(repoDir);
      const safePath = validateGitRelativePath(rawPath);

      const markers = detectConflictMarkers(resolvedContent);
      if (markers.hasMarkers) {
        throw new GitValidationError(
          `Cannot mark "${safePath}" resolved while ${markers.count} Git conflict marker(s) (<<<<<<<, =======, >>>>>>>) remain.`,
          "conflict",
          400
        );
      }

      const abs = assertNoSymlinkEscape(repoDir, safePath);
      if (existsSync(abs) && statSync(abs).isFile()) {
        const backupDir = path.join(repoDir, ".git", "nova-conflict-backups");
        mkdirSync(backupDir, { recursive: true });
        const safeBackupName = `${Date.now()}-${safePath.replace(/\//g, "__")}.bak`;
        writeFileSync(path.join(backupDir, safeBackupName), readFileSync(abs));
      }

      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, resolvedContent, "utf8");
      await this.runGit(repoDir, ["add", "--", safePath]);

      const status = await this.readStatusInternal(repoDir);
      const snapshot = this.readWorkingTreeFiles(repoDir);

      return {
        status,
        files: snapshot.files,
        message: `Resolved and staged "${safePath}".`,
      };
    });
  }

  public async abortMerge(projectId: string): Promise<GitMutationResult> {
    return this.withProjectLock(projectId, async () => {
      const repoDir = this.getRepoDir(projectId);
      this.assertInitialized(repoDir);

      await this.runGit(repoDir, ["merge", "--abort"]);
      const status = await this.readStatusInternal(repoDir);
      const snapshot = this.readWorkingTreeFiles(repoDir);

      return {
        status,
        files: snapshot.files,
        message: "Aborted merge and restored pre-merge working tree.",
      };
    });
  }

  public async completeMerge(
    projectId: string,
    rawMessage: string,
    confirmed: boolean
  ): Promise<GitMutationResult> {
    return this.withProjectLock(projectId, async () => {
      if (!confirmed) {
        throw new GitValidationError(
          "Completing a merge commit requires explicit confirmation.",
          "security",
          400
        );
      }
      const repoDir = this.getRepoDir(projectId);
      this.assertInitialized(repoDir);
      const message = validateCommitMessage(rawMessage);

      const statusBefore = await this.readStatusInternal(repoDir);
      if (!statusBefore.mergeInProgress) {
        throw new GitValidationError(
          "No merge is currently in progress.",
          "invalid-ref",
          400
        );
      }
      if (statusBefore.conflicted.length > 0) {
        throw new GitValidationError(
          `Resolve all ${statusBefore.conflicted.length} remaining conflict(s) before completing the merge.`,
          "conflict",
          409
        );
      }

      await this.ensureLocalAuthorConfigured(repoDir);
      await this.runGit(repoDir, ["commit", "-m", message]);

      const status = await this.readStatusInternal(repoDir);
      const snapshot = this.readWorkingTreeFiles(repoDir);

      return {
        status,
        files: snapshot.files,
        message: `Completed merge commit: ${message}`,
      };
    });
  }

  private copyDirectorySafely(
    srcDir: string,
    destDir: string,
    excludedFiles: GitExcludedFileEntry[]
  ): { hasGitHistory: boolean } {
    const canonicalSrc = realpathSync(srcDir);
    const srcPrefix = canonicalSrc.endsWith(path.sep)
      ? canonicalSrc
      : canonicalSrc + path.sep;
    let hasGitHistory = false;

    const copyRecursive = (currentSrc: string, relPrefix: string) => {
      for (const entry of readdirSync(currentSrc)) {
        const absSrc = path.join(currentSrc, entry);
        const rel = relPrefix ? `${relPrefix}/${entry}` : entry;
        const st = lstatSync(absSrc);

        if (st.isSymbolicLink()) {
          excludedFiles.push({ path: rel, reason: "symlink-blocked" });
          continue;
        }

        const realSrc = realpathSync(absSrc);
        if (realSrc !== canonicalSrc && !realSrc.startsWith(srcPrefix)) {
          excludedFiles.push({ path: rel, reason: "symlink-escape-blocked" });
          continue;
        }

        if (rel === ".git" && st.isDirectory()) {
          cpSync(absSrc, path.join(destDir, ".git"), {
            recursive: true,
            dereference: false,
            filter: (p) => {
              try {
                return !lstatSync(p).isSymbolicLink();
              } catch {
                return false;
              }
            },
          });
          hasGitHistory = true;
          continue;
        }

        const excluded = classifyExcludedExportPath(rel);
        if (excluded) {
          excludedFiles.push({ path: rel, reason: excluded });
          continue;
        }

        if (st.isDirectory()) {
          if (
            entry === "node_modules" ||
            entry === "dist" ||
            entry === "dist-gateway" ||
            entry === ".nova-data"
          ) {
            excludedFiles.push({ path: rel, reason: "build-or-dependency-dir" });
            continue;
          }
          mkdirSync(path.join(destDir, rel), { recursive: true });
          copyRecursive(absSrc, rel);
        } else if (st.isFile()) {
          const destFile = path.join(destDir, rel);
          mkdirSync(path.dirname(destFile), { recursive: true });
          writeFileSync(destFile, readFileSync(absSrc));
        }
      }
    };

    mkdirSync(destDir, { recursive: true });
    copyRecursive(canonicalSrc, "");
    return { hasGitHistory };
  }

  public async importFromLocalPath(
    projectId: string,
    rawLocalPath: string,
    projectName?: string
  ): Promise<GitImportResult> {
    return this.withProjectLock(projectId, async () => {
      const trimmed = rawLocalPath.trim();
      if (!trimmed || trimmed.includes("\0")) {
        throw new GitValidationError(
          "Invalid local directory path.",
          "security",
          400
        );
      }
      const resolvedSrc = path.resolve(trimmed);
      if (!existsSync(resolvedSrc) || !statSync(resolvedSrc).isDirectory()) {
        throw new GitValidationError(
          `Local directory does not exist: "${trimmed}".`,
          "invalid-ref",
          400
        );
      }
      if (this.allowedLocalRoots && this.allowedLocalRoots.length > 0) {
        const allowed = this.allowedLocalRoots.some((root) => {
          try {
            assertPathInsideRoot(root, resolvedSrc);
            return true;
          } catch {
            return false;
          }
        });
        if (!allowed) {
          throw new GitValidationError(
            "Local import path is outside the allowed directory boundaries.",
            "security",
            403
          );
        }
      }

      const repoDir = this.getRepoDir(projectId);
      if (existsSync(repoDir)) {
        rmSync(repoDir, { recursive: true, force: true });
      }
      mkdirSync(repoDir, { recursive: true });

      const excludedFiles: GitExcludedFileEntry[] = [];
      const { hasGitHistory } = this.copyDirectorySafely(
        resolvedSrc,
        repoDir,
        excludedFiles
      );

      if (hasGitHistory) {
        await this.ensureLocalAuthorConfigured(repoDir);
      }

      const snapshot = this.readWorkingTreeFiles(repoDir);
      const allExcluded = [...excludedFiles, ...snapshot.excludedFiles];
      const { runtimeId, framework } = detectFrameworkFromFiles(snapshot.files);
      const status = await this.readStatusInternal(repoDir);
      const resolvedName =
        projectName?.trim() || path.basename(resolvedSrc) || "Imported Project";

      const warnings: string[] = [];
      if (snapshot.truncated) {
        warnings.push(
          `Repository exceeded the ${MAX_IMPORT_FILES}-file / 25 MiB workspace snapshot cap; additional files remain on disk.`
        );
      }

      return {
        projectId: sanitizeGitProjectId(projectId),
        projectName: resolvedName,
        sourceType: "local-path",
        hasGitHistory,
        branch: status.branch || "main",
        detectedRuntime: runtimeId,
        detectedFramework: framework,
        files: snapshot.files,
        excludedFiles: allExcluded,
        warnings,
        truncated: snapshot.truncated,
        status,
      };
    });
  }

  public async importFromZip(
    projectId: string,
    zipBase64: string,
    projectName?: string
  ): Promise<GitImportResult> {
    return this.withProjectLock(projectId, async () => {
      if (!zipBase64 || typeof zipBase64 !== "string") {
        throw new GitValidationError(
          "ZIP archive payload is required.",
          "invalid-ref",
          400
        );
      }
      const zipBuffer = Buffer.from(zipBase64, "base64");
      if (zipBuffer.length === 0) {
        throw new GitValidationError(
          "ZIP archive is empty.",
          "invalid-ref",
          400
        );
      }

      const stagingDir = mkdtempSync(path.join(tmpdir(), "nova-git-zip-"));
      try {
        extractZipSafely(zipBuffer, stagingDir);

        const topEntries = readdirSync(stagingDir);
        let sourceRoot = stagingDir;
        if (topEntries.length === 1) {
          const only = path.join(stagingDir, topEntries[0]!);
          if (statSync(only).isDirectory() && topEntries[0] !== ".git") {
            sourceRoot = only;
          }
        }

        const repoDir = this.getRepoDir(projectId);
        if (existsSync(repoDir)) {
          rmSync(repoDir, { recursive: true, force: true });
        }
        mkdirSync(repoDir, { recursive: true });

        const excludedFiles: GitExcludedFileEntry[] = [];
        const { hasGitHistory } = this.copyDirectorySafely(
          sourceRoot,
          repoDir,
          excludedFiles
        );

        if (hasGitHistory) {
          await this.ensureLocalAuthorConfigured(repoDir);
        }

        const snapshot = this.readWorkingTreeFiles(repoDir);
        const allExcluded = [...excludedFiles, ...snapshot.excludedFiles];
        const { runtimeId, framework } = detectFrameworkFromFiles(snapshot.files);
        const status = await this.readStatusInternal(repoDir);
        const resolvedName = projectName?.trim() || "Imported ZIP Project";

        const warnings: string[] = [];
        if (snapshot.truncated) {
          warnings.push(
            `Archive exceeded the ${MAX_IMPORT_FILES}-file / 25 MiB workspace snapshot cap.`
          );
        }

        return {
          projectId: sanitizeGitProjectId(projectId),
          projectName: resolvedName,
          sourceType: "zip",
          hasGitHistory,
          branch: status.branch || "main",
          detectedRuntime: runtimeId,
          detectedFramework: framework,
          files: snapshot.files,
          excludedFiles: allExcluded,
          warnings,
          truncated: snapshot.truncated,
          status,
        };
      } finally {
        rmSync(stagingDir, { recursive: true, force: true });
      }
    });
  }

  public async importFromRemote(
    projectId: string,
    rawRemoteUrl: string,
    options: {
      projectName?: string;
      branch?: string;
      depth?: number;
      authToken?: string | null;
      signal?: AbortSignal;
    } = {}
  ): Promise<GitImportResult> {
    return this.withProjectLock(projectId, async () => {
      const remoteUrl = await validateGitRemoteUrl(rawRemoteUrl, {
        allowLocalPath: this.allowLocalRemotes,
        allowedLocalRoots: this.allowedLocalRoots,
        dnsLookup: this.dnsLookup,
      });

      const branch = options.branch
        ? validateGitBranchName(options.branch)
        : undefined;

      const repoDir = this.getRepoDir(projectId);
      if (existsSync(repoDir)) {
        rmSync(repoDir, { recursive: true, force: true });
      }

      const args = ["clone"];
      if (branch) {
        args.push("--branch", branch);
      }
      if (options.depth && options.depth > 0) {
        args.push("--depth", String(Math.floor(options.depth)));
      }
      args.push("--", remoteUrl, repoDir);

      const token = this.resolveAuthToken(options.authToken);
      await this.runner.run({
        cwd: this.reposRoot,
        args,
        env: this.env,
        authToken: token,
        signal: options.signal,
        timeoutMs: 120_000,
      });

      await this.ensureLocalAuthorConfigured(repoDir);
      const snapshot = this.readWorkingTreeFiles(repoDir);
      const { runtimeId, framework } = detectFrameworkFromFiles(snapshot.files);
      const status = await this.readStatusInternal(repoDir);

      const inferredName = (() => {
        if (options.projectName?.trim()) return options.projectName.trim();
        const base = path.basename(remoteUrl).replace(/\.git$/i, "");
        return base || "Cloned Repository";
      })();

      const warnings: string[] = [];
      if (snapshot.truncated) {
        warnings.push(
          `Cloned repository exceeded the ${MAX_IMPORT_FILES}-file / 25 MiB workspace snapshot cap.`
        );
      }

      return {
        projectId: sanitizeGitProjectId(projectId),
        projectName: inferredName,
        sourceType: "remote-https",
        hasGitHistory: true,
        branch: status.branch || branch || "main",
        detectedRuntime: runtimeId,
        detectedFramework: framework,
        files: snapshot.files,
        excludedFiles: snapshot.excludedFiles,
        warnings,
        truncated: snapshot.truncated,
        status,
      };
    });
  }
}
