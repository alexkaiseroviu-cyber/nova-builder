import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import {
  validateNpmPackageName,
  validateNpmVersionRange,
} from "../../src/core/fullstack/dependencyManager.js";
import type { DependencyInstallResult } from "../../src/core/runtime/contracts.js";
import { redactRuntimeText } from "../../src/core/runtime/diagnostics.js";
import { buildScrubbedRuntimeEnv } from "./envScrubber.js";

export interface PackageManagerAdapter {
  readonly name: "npm";
  install(input: {
    workspaceRoot: string;
    packages: Array<{ name: string; version: string }>;
    approved: boolean;
    signal?: AbortSignal;
    onOutput?: (chunk: string) => void;
  }): Promise<DependencyInstallResult>;
}

export class NpmPackageManagerAdapter implements PackageManagerAdapter {
  public readonly name = "npm" as const;

  public async install(input: {
    workspaceRoot: string;
    packages: Array<{ name: string; version: string }>;
    approved: boolean;
    signal?: AbortSignal;
    onOutput?: (chunk: string) => void;
  }): Promise<DependencyInstallResult> {
    const start = Date.now();

    if (!input.approved) {
      return {
        state: "failed",
        packageManager: "npm",
        installedPackages: [],
        lockfileUpdated: false,
        lifecycleScriptsIgnored: true,
        output: "",
        error:
          "Explicit user approval (approved: true) is required before installing dependencies.",
        durationMs: Date.now() - start,
      };
    }

    if (input.packages.length === 0) {
      return {
        state: "succeeded",
        packageManager: "npm",
        installedPackages: [],
        lockfileUpdated: existsSync(
          path.join(input.workspaceRoot, "package-lock.json")
        ),
        lifecycleScriptsIgnored: true,
        output: "No external packages required installation.",
        durationMs: Date.now() - start,
      };
    }

    // Validate every package name and semver range strictly before spawning
    const specifiers: string[] = [];
    for (const pkg of input.packages) {
      const nameCheck = validateNpmPackageName(pkg.name);
      if (!nameCheck.valid) {
        return {
          state: "failed",
          packageManager: "npm",
          installedPackages: [],
          lockfileUpdated: false,
          lifecycleScriptsIgnored: true,
          output: "",
          error: nameCheck.reason ?? `Invalid package name "${pkg.name}".`,
          durationMs: Date.now() - start,
        };
      }
      const verCheck = validateNpmVersionRange(pkg.version);
      if (!verCheck.valid) {
        return {
          state: "failed",
          packageManager: "npm",
          installedPackages: [],
          lockfileUpdated: false,
          lifecycleScriptsIgnored: true,
          output: "",
          error:
            verCheck.reason ?? `Invalid version range for "${pkg.name}".`,
          durationMs: Date.now() - start,
        };
      }
      specifiers.push(`${pkg.name}@${pkg.version}`);
    }

    const args = [
      "install",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--package-lock",
      ...specifiers,
    ];

    const env = buildScrubbedRuntimeEnv(process.env, {
      NOVA_RUNTIME_INSTALL: "1",
    });

    return await new Promise<DependencyInstallResult>((resolve) => {
      const child = spawn("npm", args, {
        cwd: input.workspaceRoot,
        env,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
      });

      let output = "";
      let cancelled = false;

      const append = (buf: Buffer) => {
        const text = redactRuntimeText(buf.toString("utf8"));
        if (output.length < 32_000) {
          output += text;
        }
        input.onOutput?.(text);
      };

      child.stdout?.on("data", append);
      child.stderr?.on("data", append);

      const onAbort = () => {
        cancelled = true;
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
      };

      if (input.signal) {
        if (input.signal.aborted) {
          onAbort();
        } else {
          input.signal.addEventListener("abort", onAbort, { once: true });
        }
      }

      child.on("error", (err) => {
        input.signal?.removeEventListener("abort", onAbort);
        resolve({
          state: cancelled ? "cancelled" : "failed",
          packageManager: "npm",
          installedPackages: [],
          lockfileUpdated: false,
          lifecycleScriptsIgnored: true,
          output,
          error: cancelled ? "Dependency installation cancelled." : err.message,
          durationMs: Date.now() - start,
        });
      });

      child.on("close", (code) => {
        input.signal?.removeEventListener("abort", onAbort);
        const lockfileUpdated = existsSync(
          path.join(input.workspaceRoot, "package-lock.json")
        );
        if (cancelled) {
          resolve({
            state: "cancelled",
            packageManager: "npm",
            installedPackages: [],
            lockfileUpdated,
            lifecycleScriptsIgnored: true,
            output,
            error: "Dependency installation cancelled by user.",
            durationMs: Date.now() - start,
          });
          return;
        }
        if (code === 0) {
          resolve({
            state: "succeeded",
            packageManager: "npm",
            installedPackages: input.packages.map((p) => p.name),
            lockfileUpdated,
            lifecycleScriptsIgnored: true,
            output,
            durationMs: Date.now() - start,
          });
          return;
        }
        resolve({
          state: "failed",
          packageManager: "npm",
          installedPackages: [],
          lockfileUpdated,
          lifecycleScriptsIgnored: true,
          output,
          error: `npm install exited with code ${code ?? "unknown"}.`,
          durationMs: Date.now() - start,
        });
      });
    });
  }
}
