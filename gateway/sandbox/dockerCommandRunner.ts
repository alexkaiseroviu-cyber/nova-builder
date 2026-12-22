import { spawn } from "node:child_process";
import { redactSecrets } from "../env.js";

export interface DockerCommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  canceled: boolean;
  notFound: boolean;
}

export interface DockerCommandOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  env?: Record<string, string | undefined>;
}

export interface DockerCommandRunner {
  exec(
    args: readonly string[],
    options?: DockerCommandOptions
  ): Promise<DockerCommandResult>;
}

const MAX_OUTPUT_BYTES = 128 * 1024;
const DEFAULT_TIMEOUT_MS = 20_000;

export class ChildProcessDockerRunner implements DockerCommandRunner {
  private readonly binary: string;

  constructor(binary = "docker") {
    if (!/^[a-zA-Z0-9._/-]+$/.test(binary)) {
      throw new Error("Invalid container runtime binary path.");
    }
    this.binary = binary;
  }

  public exec(
    args: readonly string[],
    options?: DockerCommandOptions
  ): Promise<DockerCommandResult> {
    const timeoutMs = Math.max(
      1_000,
      Math.min(120_000, options?.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    );
    const signal = options?.signal;

    return new Promise<DockerCommandResult>((resolve) => {
      if (signal?.aborted) {
        resolve({
          exitCode: null,
          stdout: "",
          stderr: "Command aborted before start.",
          timedOut: false,
          canceled: true,
          notFound: false,
        });
        return;
      }

      let stdout = "";
      let stderr = "";
      let timedOut = false;
      let canceled = false;
      let settled = false;

      const child = spawn(this.binary, [...args], {
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
        env: options?.env ?? {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          DOCKER_HOST: process.env.DOCKER_HOST,
          DOCKER_CONFIG: process.env.DOCKER_CONFIG,
        },
      });

      const finish = (result: DockerCommandResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        resolve({
          ...result,
          stdout: redactSecrets(result.stdout),
          stderr: redactSecrets(result.stderr),
        });
      };

      const onAbort = () => {
        canceled = true;
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
      };

      signal?.addEventListener("abort", onAbort, { once: true });

      const timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }, timeoutMs);

      child.stdout?.on("data", (chunk: Buffer) => {
        if (stdout.length < MAX_OUTPUT_BYTES) {
          stdout += chunk.toString("utf8");
        }
      });

      child.stderr?.on("data", (chunk: Buffer) => {
        if (stderr.length < MAX_OUTPUT_BYTES) {
          stderr += chunk.toString("utf8");
        }
      });

      child.on("error", (err: NodeJS.ErrnoException) => {
        finish({
          exitCode: null,
          stdout,
          stderr: err.message,
          timedOut,
          canceled,
          notFound: err.code === "ENOENT",
        });
      });

      child.on("close", (code) => {
        finish({
          exitCode: code,
          stdout,
          stderr,
          timedOut,
          canceled,
          notFound: false,
        });
      });
    });
  }
}
