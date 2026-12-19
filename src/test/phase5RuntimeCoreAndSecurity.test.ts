import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildScrubbedRuntimeEnv } from "../../gateway/runtime/envScrubber";
import {
  WorkspaceMaterializer,
  WorkspaceSecurityError,
} from "../../gateway/runtime/workspaceMaterializer";
import { getProjectTemplate } from "../core/projects/templates";
import {
  detectProjectRuntime,
  isIgnoredRuntimePath,
  isReloadRelevantPath,
  validateRuntimeConfig,
} from "../core/runtime/compatibility";
import {
  appendBounded,
  buildAIRepairPrompt,
  createRuntimeDiagnostic,
  redactRuntimeText,
} from "../core/runtime/diagnostics";
import {
  assertRuntimeStateTransition,
  canTransitionRuntimeState,
  InvalidRuntimeTransitionError,
  isRuntimeActiveState,
} from "../core/runtime/lifecycle";
import { validatePreviewUrl } from "../core/runtime/previewUrl";

describe("Phase 5 — Runtime Lifecycle, Compatibility, Diagnostics & Security", () => {
  it("enforces valid and invalid runtime lifecycle transitions", () => {
    expect(canTransitionRuntimeState("idle", "preparing")).toBe(true);
    expect(canTransitionRuntimeState("preparing", "starting")).toBe(true);
    expect(canTransitionRuntimeState("starting", "running")).toBe(true);
    expect(canTransitionRuntimeState("running", "reloading")).toBe(true);
    expect(canTransitionRuntimeState("reloading", "running")).toBe(true);
    expect(canTransitionRuntimeState("running", "stopping")).toBe(true);
    expect(canTransitionRuntimeState("stopping", "stopped")).toBe(true);

    // Invalid transitions
    expect(canTransitionRuntimeState("idle", "running")).toBe(false);
    expect(canTransitionRuntimeState("idle", "reloading")).toBe(false);
    expect(canTransitionRuntimeState("running", "starting")).toBe(false);
    expect(canTransitionRuntimeState("stopped", "running")).toBe(false);
    expect(() => assertRuntimeStateTransition("idle", "running")).toThrow(
      InvalidRuntimeTransitionError
    );

    expect(isRuntimeActiveState("running")).toBe(true);
    expect(isRuntimeActiveState("starting")).toBe(true);
    expect(isRuntimeActiveState("stopped")).toBe(false);
    expect(isRuntimeActiveState("failed")).toBe(false);
  });

  it("detects supported React/TS and static web projects and rejects unsupported or unsafe projects", () => {
    const reactFiles = getProjectTemplate("react-web").createStarterFiles(
      "Demo App",
      new Date().toISOString()
    );
    const reactReport = detectProjectRuntime(reactFiles);
    expect(reactReport.supported).toBe(true);
    expect(reactReport.adapterId).toBe("vite-react");
    expect(reactReport.entryPoint).toBe("src/main.tsx");

    const staticReport = detectProjectRuntime([
      { path: "index.html", content: "<!doctype html><html><body>Hi</body></html>" },
      { path: "styles.css", content: "body { color: red; }" },
    ]);
    expect(staticReport.supported).toBe(true);
    expect(staticReport.adapterId).toBe("static-web");

    const blankTsFiles = getProjectTemplate("blank-ts").createStarterFiles(
      "CLI Tool",
      new Date().toISOString()
    );
    const blankReport = detectProjectRuntime(blankTsFiles);
    expect(blankReport.supported).toBe(false);
    expect(blankReport.issues[0]).toContain("index.html");

    const badPkg = detectProjectRuntime([
      { path: "index.html", content: "<html></html>" },
      { path: "package.json", content: "{ not valid json" },
    ]);
    expect(badPkg.supported).toBe(false);
    expect(badPkg.issues[0]).toContain("invalid JSON");

    const missingScript = detectProjectRuntime([
      {
        path: "index.html",
        content: '<html><body><script type="module" src="/src/missing.tsx"></script></body></html>',
      },
    ]);
    expect(missingScript.supported).toBe(false);
    expect(missingScript.issues[0]).toContain("src/missing.tsx");

    const envFile = detectProjectRuntime([
      { path: "index.html", content: "<html></html>" },
      { path: ".env", content: "OPENAI_API_KEY=sk-secret" },
    ]);
    expect(envFile.supported).toBe(false);
    expect(envFile.issues[0]).toContain(".env");
  });

  it("validates runtime config and blocks arbitrary commands or env overrides", () => {
    expect(validateRuntimeConfig({ adapterId: "vite-react", autoReload: true }).valid).toBe(true);
    expect(validateRuntimeConfig({ command: "rm -rf /" }).valid).toBe(false);
    expect(validateRuntimeConfig({ shell: "/bin/sh" }).valid).toBe(false);
    expect(validateRuntimeConfig({ env: { PATH: "/evil" } }).valid).toBe(false);
    expect(validateRuntimeConfig({ port: 80 }).valid).toBe(false);
    expect(validateRuntimeConfig({ startupTimeoutMs: 10 }).valid).toBe(false);

    expect(isIgnoredRuntimePath("node_modules/react/index.js")).toBe(true);
    expect(isIgnoredRuntimePath("dist/bundle.js")).toBe(true);
    expect(isIgnoredRuntimePath(".env.local")).toBe(true);
    expect(isReloadRelevantPath("src/App.tsx")).toBe(true);
    expect(isReloadRelevantPath("README.md")).toBe(false);
  });

  it("strictly validates loopback-only preview URLs", () => {
    expect(validatePreviewUrl("http://127.0.0.1:41234/").valid).toBe(true);
    expect(validatePreviewUrl("http://localhost:5173/").valid).toBe(true);

    expect(validatePreviewUrl("javascript:alert(1)").valid).toBe(false);
    expect(validatePreviewUrl("data:text/html,<h1>x</h1>").valid).toBe(false);
    expect(validatePreviewUrl("file:///etc/passwd").valid).toBe(false);
    expect(validatePreviewUrl("http://example.com:8080/").valid).toBe(false);
    expect(validatePreviewUrl("http://127.0.0.1:80/").valid).toBe(false);
    expect(validatePreviewUrl("http://user:pass@127.0.0.1:41234/").valid).toBe(false);
    expect(validatePreviewUrl("https://127.0.0.1:41234/").valid).toBe(false);
  });

  it("scrubs AI provider keys and secrets from spawned child process environments", () => {
    const scrubbed = buildScrubbedRuntimeEnv(
      {
        PATH: "/usr/bin:/bin",
        OPENAI_API_KEY: "sk-live-secret-1234567890123456",
        ANTHROPIC_API_KEY: "sk-ant-secret-1234567890123456",
        GEMINI_API_KEY: "AIzaSySecretKey1234567890123456",
        NVIDIA_API_KEY: "nvapi-secret-1234567890123456",
        AWS_SECRET_ACCESS_KEY: "super-secret",
        RANDOM_HOST_VAR: "should-not-leak",
      },
      {
        NOVA_RUNTIME_PORT: "0",
        NOVA_RUNTIME_WORKSPACE: "/tmp/ws",
      }
    );

    expect(scrubbed.PATH).toBe("/usr/bin:/bin");
    expect(scrubbed.NODE_ENV).toBe("development");
    expect(scrubbed.NOVA_RUNTIME_PORT).toBe("0");
    expect(scrubbed.OPENAI_API_KEY).toBeUndefined();
    expect(scrubbed.ANTHROPIC_API_KEY).toBeUndefined();
    expect(scrubbed.GEMINI_API_KEY).toBeUndefined();
    expect(scrubbed.NVIDIA_API_KEY).toBeUndefined();
    expect(scrubbed.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(scrubbed.RANDOM_HOST_VAR).toBeUndefined();

    expect(() =>
      buildScrubbedRuntimeEnv({}, { OPENAI_API_KEY: "sk-should-reject" })
    ).toThrow(/NOVA_RUNTIME_/);
  });

  it("materializes workspaces safely, rejects path traversal/symlinks/.env, and cleans up", () => {
    const mat = new WorkspaceMaterializer();
    try {
      const root = mat.materializeProject("proj-safe", [
        { path: "index.html", content: "<html></html>" },
        { path: "src/App.tsx", content: "export const x = 1;" },
      ]);
      expect(existsSync(path.join(root, "src/App.tsx"))).toBe(true);

      expect(() => mat.resolveSafeFilePath(root, "../escape.txt")).toThrow(
        WorkspaceSecurityError
      );
      expect(() => mat.resolveSafeFilePath(root, "/etc/passwd")).toThrow(
        WorkspaceSecurityError
      );
      expect(() => mat.resolveSafeFilePath(root, ".env")).toThrow(
        WorkspaceSecurityError
      );

      // Symlink escape detection
      const outsideDir = path.join(mat.baseRoot, "outside-target");
      mkdirSync(outsideDir, { recursive: true });
      writeFileSync(path.join(outsideDir, "secret.txt"), "top-secret");
      symlinkSync(outsideDir, path.join(root, "linked"));
      expect(() => mat.resolveSafeFilePath(root, "linked/secret.txt")).toThrow(
        WorkspaceSecurityError
      );

      mat.cleanupProject("proj-safe");
      expect(existsSync(root)).toBe(false);
    } finally {
      mat.cleanupAll();
    }
  });

  it("normalizes diagnostics, extracts real locations, redacts secrets, and builds AI repair prompts", () => {
    const redacted = redactRuntimeText(
      "Failed with sk-1234567890abcdefghijklmnop and Bearer secret_token_1234567890"
    );
    expect(redacted).not.toContain("sk-1234567890");
    expect(redacted).not.toContain("secret_token_1234567890");
    expect(redacted).toContain("[REDACTED]");

    const diag = createRuntimeDiagnostic({
      severity: "error",
      category: "typescript",
      message: "/tmp/ws/src/App.tsx:14:9: Unexpected token",
      projectId: "p1",
      runtimeId: "rt-1",
      source: "compiler",
      workspaceRoot: "/tmp/ws",
    });
    expect(diag.filePath).toBe("src/App.tsx");
    expect(diag.line).toBe(14);
    expect(diag.column).toBe(9);

    // Does not fabricate location when none exists
    const noLoc = createRuntimeDiagnostic({
      severity: "error",
      category: "server",
      message: "Generic server failure",
      projectId: "p1",
      runtimeId: "rt-1",
      source: "server",
    });
    expect(noLoc.filePath).toBeUndefined();
    expect(noLoc.line).toBeUndefined();

    // Bounded buffer
    let buf: number[] = [];
    for (let i = 0; i < 5; i++) buf = appendBounded(buf, i, 3);
    expect(buf).toEqual([2, 3, 4]);

    // Repair prompt
    const prompt = buildAIRepairPrompt([diag], "src/App.tsx");
    expect(prompt).toContain("src/App.tsx:14:9");
    expect(prompt).toContain("Unexpected token");
    expect(prompt).toContain("structured JSON generation plan");
  });
});
