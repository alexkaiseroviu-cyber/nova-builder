import { spawn, type ChildProcess } from "node:child_process";
import type { GitErrorCategory } from "../../src/core/git/contracts.js";
import { readConfiguredCredential, redactSecrets } from "../env.js";

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_OUTPUT_BYTES = 2 * 1024 * 1024;

const ALLOWED_GIT_ENV_KEYS = [
  "PATH",
  "HOME",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "TZ",
  "SYSTEMROOT",
  "COMSPEC",
] as const;

/**
 * Mandatory Git safety flags prepended to every spawned Git command:
 * - core.hooksPath=/dev/null prevents imported or malicious .git/hooks from executing
 * - core.fsmonitor=false prevents malicious fsmonitor hooks from executing
 * - protocol.ext.allow=never blocks ext:: remote command execution
 * - credential.helper= disables external credential helpers
 * - core.quotePath=false returns raw UTF-8 paths in porcelain output
 */
export const GIT_SAFETY_CONFIG_ARGS: readonly string[] = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.autocrlf=false",
  "-c",
  "protocol.ext.allow=never",
  "-c",
  "credential.helper=",
  "-c",
  "core.quotePath=false",
];

export interface GitCommandOptions {
  cwd: string;
  args: readonly string[];
  env?: Record<string, string | undefined>;
  authToken?: string | null;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxOutputBytes?: number;
  allowNonZeroExit?: boolean;
}

export interface GitCommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  truncated: boolean;
}

export class GitRunnerError extends Error {
  public readonly category: GitErrorCategory;
  public readonly exitCode: number;
  public readonly stderr: string;
  public readonly stdout: string;

  constructor(
    message: string,
    category: GitErrorCategory,
    exitCode: number,
    stderr: string,
    stdout: string
  ) {
    super(message);
    this.name = "GitRunnerError";
    this.category = category;
    this.exitCode = exitCode;
    this.stderr = stderr;
    this.stdout = stdout;
  }
}

export function classifyGitError(stderr: string, stdout = ""): GitErrorCategory {
  const combined = `${stderr}\n${stdout}`.toLowerCase();
  if (
    combined.includes("authentication failed") ||
    combined.includes("could not read username") ||
    combined.includes("invalid username or password") ||
    combined.includes("terminal prompts disabled") ||
    combined.includes("http basic: access denied") ||
    combined.includes("401") ||
    combined.includes("403") ||
    combined.includes("permission to ")
  ) {
    return "auth";
  }
  if (
    combined.includes("conflict") ||
    combined.includes("automatic merge failed") ||
    combined.includes("unmerged files") ||
    combined.includes("unresolved conflict")
  ) {
    return "conflict";
  }
  if (
    combined.includes("your local changes") ||
    combined.includes("untracked working tree files would be overwritten") ||
    combined.includes("please commit your changes or stash them") ||
    combined.includes("working tree is not clean")
  ) {
    return "dirty-tree";
  }
  if (
    combined.includes("not a git repository") ||
    combined.includes("does not have any commits yet")
  ) {
    return "not-a-repo";
  }
  if (
    combined.includes("unknown revision") ||
    combined.includes("bad revision") ||
    combined.includes("invalid reference") ||
    combined.includes("not a valid ref") ||
    combined.includes("pathspec") ||
    combined.includes("already exists") ||
    combined.includes("not found")
  ) {
    return "invalid-ref";
  }
  if (
    combined.includes("could not resolve host") ||
    combined.includes("failed to connect") ||
    combined.includes("unable to access") ||
    combined.includes("network is unreachable") ||
    combined.includes("timed out") ||
    combined.includes("connection reset")
  ) {
    return "network";
  }
  return "unknown";
}

export function resolveServerGitToken(
  env: Record<string, string | undefined> = process.env
): { token: string | null; source: "GITHUB_TOKEN" | "GIT_TOKEN" | null } {
  const github = readConfiguredCredential("GITHUB_TOKEN", env);
  if (github) return { token: github, source: "GITHUB_TOKEN" };
  const git = readConfiguredCredential("GIT_TOKEN", env);
  if (git) return { token: git, source: "GIT_TOKEN" };
  return { token: null, source: null };
}

export function buildScrubbedGitEnv(
  hostEnv: Record<string, string | undefined>
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of ALLOWED_GIT_ENV_KEYS) {
    const val = hostEnv[key];
    if (typeof val === "string") {
      env[key] = val;
    }
  }
  env.LC_ALL = "C";
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_CONFIG_GLOBAL = "/dev/null";
  env.GIT_ASKPASS = "";
  env.SSH_ASKPASS = "";
  return env;
}

export class GitRunner {
  private readonly activeProcesses = new Set<ChildProcess>();

  public async run(options: GitCommandOptions): Promise<GitCommandResult> {
    const hostEnv = options.env ?? process.env;
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    const authToken = options.authToken?.trim() || null;

    const fullArgs: string[] = [...GIT_SAFETY_CONFIG_ARGS];
    const extraSecrets: string[] = [];

    if (authToken) {
      const encoded = Buffer.from(`x-access-token:${authToken}`, "utf8").toString(
        "base64"
      );
      fullArgs.push(
        "-c",
        `http.extraHeader=Authorization: Basic ${encoded}`
      );
      extraSecrets.push(authToken, encoded);
    }

    fullArgs.push(...options.args);

    const scrubbedEnv = buildScrubbedGitEnv(hostEnv);

    return new Promise<GitCommandResult>((resolve, reject) => {
      if (options.signal?.aborted) {
        reject(
          new GitRunnerError(
            "Git operation was cancelled.",
            "unknown",
            130,
            "Cancelled",
            ""
          )
        );
        return;
      }

      const child = spawn("git", fullArgs, {
        cwd: options.cwd,
        env: scrubbedEnv,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
      });

      this.activeProcesses.add(child);

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let truncated = false;
      let settled = false;

      const cleanup = () => {
        this.activeProcesses.delete(child);
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
      };

      const killChild = () => {
        if (!child.killed) {
          child.kill("SIGTERM");
          setTimeout(() => {
            if (!child.killed) child.kill("SIGKILL");
          }, 1500).unref();
        }
      };

      const onAbort = () => {
        killChild();
      };

      options.signal?.addEventListener("abort", onAbort, { once: true });

      const timer = setTimeout(() => {
        killChild();
      }, timeoutMs);
      timer.unref();

      child.stdout?.on("data", (chunk: Buffer) => {
        if (stdoutBytes < maxOutputBytes) {
          const remaining = maxOutputBytes - stdoutBytes;
          const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
          stdoutChunks.push(slice);
          stdoutBytes += slice.length;
          if (chunk.length > remaining) truncated = true;
        } else {
          truncated = true;
        }
      });

      child.stderr?.on("data", (chunk: Buffer) => {
        if (stderrBytes < maxOutputBytes) {
          const remaining = maxOutputBytes - stderrBytes;
          const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
          stderrChunks.push(slice);
          stderrBytes += slice.length;
          if (chunk.length > remaining) truncated = true;
        } else {
          truncated = true;
        }
      });

      child.on("error", (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        const message = redactSecrets(err.message, hostEnv, extraSecrets);
        reject(new GitRunnerError(message, "unknown", 1, message, ""));
      });

      child.on("close", (code, signal) => {
        if (settled) return;
        settled = true;
        cleanup();

        const rawStdout = Buffer.concat(stdoutChunks).toString("utf8");
        const rawStderr = Buffer.concat(stderrChunks).toString("utf8");
        const stdout = redactSecrets(rawStdout, hostEnv, extraSecrets);
        const stderr = redactSecrets(rawStderr, hostEnv, extraSecrets);
        const exitCode = code ?? (signal ? 130 : 1);

        if (exitCode !== 0 && !options.allowNonZeroExit) {
          const category = options.signal?.aborted
            ? "unknown"
            : classifyGitError(stderr, stdout);
          const friendlyMessage = options.signal?.aborted
            ? "Git operation was cancelled."
            : stderr.trim() || stdout.trim() || `Git command exited with code ${exitCode}.`;
          reject(
            new GitRunnerError(
              friendlyMessage,
              category,
              exitCode,
              stderr,
              stdout
            )
          );
          return;
        }

        resolve({ stdout, stderr, exitCode, truncated });
      });
    });
  }

  public disposeAll(): void {
    for (const child of this.activeProcesses) {
      if (!child.killed) {
        child.kill("SIGTERM");
      }
    }
    this.activeProcesses.clear();
  }
}
