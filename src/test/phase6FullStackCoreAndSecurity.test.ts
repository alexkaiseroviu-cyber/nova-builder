import { describe, expect, it } from "vitest";
import {
  buildOpenApiDocument,
  discoverApiRoutes,
} from "../core/fullstack/apiContract";
import {
  analyzeMigrationSql,
  discoverMigrationFiles,
  maskSensitiveRow,
  validateSqlIdentifier,
} from "../core/fullstack/databaseSchema";
import {
  buildDependencyInstallPlan,
  validateNpmPackageName,
  validateNpmVersionRange,
} from "../core/fullstack/dependencyManager";
import {
  isEnvTemplateFile,
  isSecretEnvFile,
  maskSecretValue,
  parseEnvExample,
  sanitizeProjectEnvMap,
  validateProjectEnv,
} from "../core/fullstack/envConfig";
import { buildGenerationContext } from "../core/generation/contextBuilder";
import { ProjectService } from "../core/projects/projectService";
import { getProjectTemplate } from "../core/projects/templates";
import {
  detectProjectRuntime,
  validateRuntimeConfig,
} from "../core/runtime/compatibility";
import {
  buildAIRepairPrompt,
  createRuntimeDiagnostic,
  redactRuntimeText,
} from "../core/runtime/diagnostics";
import { MemoryStorageAdapter } from "../core/storage/memoryAdapter";

describe("Phase 6 — Full-Stack Capability Detection, Env, API, Schema, Deps & AI Context", () => {
  it("detects fullstack-react-node and node-api projects from actual files and allows .env.example while rejecting .env", () => {
    const fullstackFiles = getProjectTemplate("fullstack-app")
      .createStarterFiles("Nova Fullstack", new Date().toISOString())
      .map((f) => ({ path: f.path, content: f.content }));

    const fsReport = detectProjectRuntime(fullstackFiles);
    expect(fsReport.supported).toBe(true);
    expect(fsReport.adapterId).toBe("fullstack-react-node");
    expect(fsReport.hasFrontend).toBe(true);
    expect(fsReport.hasBackend).toBe(true);
    expect(fsReport.hasDatabase).toBe(true);
    expect(fsReport.hasAuth).toBe(true);
    expect(fsReport.frontendRoot).toBe("frontend");
    expect(fsReport.backendEntry).toBe("backend/src/server.ts");
    expect(fsReport.detectedRoutes?.some((r) => r.path === "/api/health")).toBe(true);

    const apiFiles = getProjectTemplate("fullstack-api")
      .createStarterFiles("Nova API", new Date().toISOString())
      .map((f) => ({ path: f.path, content: f.content }));
    const apiReport = detectProjectRuntime(apiFiles);
    expect(apiReport.supported).toBe(true);
    expect(apiReport.adapterId).toBe("node-api");
    expect(apiReport.hasBackend).toBe(true);
    expect(apiReport.hasFrontend).toBe(false);

    // .env secret files remain strictly forbidden
    const withSecretEnv = [
      ...fullstackFiles,
      { path: ".env", content: "SESSION_SECRET=topsecret" },
    ];
    const secretReport = detectProjectRuntime(withSecretEnv);
    expect(secretReport.supported).toBe(false);
    expect(secretReport.issues[0]).toContain("Forbidden secret file");
  });

  it("validates runtime config including mode and project envVars while rejecting reserved keys", () => {
    const ok = validateRuntimeConfig({
      mode: "fullstack",
      adapterId: "fullstack-react-node",
      envVars: { APP_TITLE: "Demo", AUTH_RATE_LIMIT_MAX: "30" },
    });
    expect(ok.valid).toBe(true);
    expect(ok.config.mode).toBe("fullstack");

    const bad = validateRuntimeConfig({
      envVars: { OPENAI_API_KEY: "sk-12345678901234567890" },
    });
    expect(bad.valid).toBe(false);
    expect(bad.errors.join(" ")).toContain("reserved");
  });

  it("parses .env.example, separates public vs private vars, masks secrets, and strips .env from exports", async () => {
    expect(isEnvTemplateFile(".env.example")).toBe(true);
    expect(isSecretEnvFile(".env.example")).toBe(false);
    expect(isSecretEnvFile(".env")).toBe(true);
    expect(isSecretEnvFile("backend/.env.local")).toBe(true);

    const parsed = parseEnvExample(
      ["# Public title", "VITE_APP_TITLE=Demo", "# Required API token", "STRIPE_SECRET="].join("\n")
    );
    expect(parsed).toHaveLength(2);
    expect(parsed[0]?.scope).toBe("frontend-public");
    expect(parsed[1]?.scope).toBe("backend-private");
    expect(parsed[1]?.isSecret).toBe(true);
    expect(parsed[1]?.required).toBe(true);
    expect(maskSecretValue("my-super-secret-value")).toBe("my••••ue");

    const report = validateProjectEnv([
      {
        path: ".env.example",
        content: ["VITE_SECRET_KEY=oops", "CUSTOM_REQUIRED_VAR="].join("\n"),
      },
    ]);
    expect(report.missingRequired).toContain("CUSTOM_REQUIRED_VAR");
    expect(report.warnings.some((w) => w.includes("frontend-public"))).toBe(true);

    const sanitized = sanitizeProjectEnvMap({
      VALID_VAR: "ok",
      NOVA_GATEWAY_SECRET: "nope",
    });
    expect(sanitized.valid).toBe(false);

    // ProjectService export strips secret .env files while preserving .env.example
    const storage = new MemoryStorageAdapter();
    const svc = new ProjectService(storage);
    const project = await svc.createProject({
      name: "Export Test",
      templateId: "fullstack-app",
    });
    await svc.createFile(project.id, ".env", "SESSION_SECRET=should-not-export");
    const exported = JSON.parse(await svc.exportProjectJSON(project.id)) as {
      project: { files: Array<{ path: string }> };
    };
    const paths = exported.project.files.map((f) => f.path);
    expect(paths).toContain(".env.example");
    expect(paths).not.toContain(".env");
  });

  it("discovers backend API routes and generates OpenAPI 3.1 contract", () => {
    const files = getProjectTemplate("fullstack-app")
      .createStarterFiles("Contract App", new Date().toISOString())
      .map((f) => ({ path: f.path, content: f.content }));

    const routes = discoverApiRoutes(files);
    expect(routes.some((r) => r.method === "GET" && r.path === "/api/health")).toBe(true);
    expect(routes.some((r) => r.method === "POST" && r.path === "/api/auth/register")).toBe(true);
    expect(routes.some((r) => r.method === "POST" && r.path === "/api/auth/login")).toBe(true);
    expect(routes.some((r) => r.method === "GET" && r.path === "/api/tasks" && r.requiresAuth)).toBe(true);

    const doc = buildOpenApiDocument("Contract App", routes);
    expect(doc.openapi).toBe("3.1.0");
    expect((doc.paths as Record<string, unknown>)["/api/health"]).toBeDefined();
  });

  it("analyzes SQL migrations for destructive ops, rollback markers, identifiers, and sensitive rows", () => {
    const safe = analyzeMigrationSql(
      ["CREATE TABLE notes (id TEXT PRIMARY KEY);", "-- @down", "DROP TABLE notes;"].join("\n")
    );
    expect(safe.isDestructive).toBe(false);
    expect(safe.downSql).toContain("DROP TABLE notes");

    const destructive = analyzeMigrationSql("DROP TABLE legacy_users;");
    expect(destructive.isDestructive).toBe(true);
    expect(destructive.warnings[0]).toContain("DROP TABLE");

    expect(() => validateSqlIdentifier("users; DROP TABLE users")).toThrow();
    expect(validateSqlIdentifier("user_tasks_1")).toBe("user_tasks_1");

    const masked = maskSensitiveRow({
      id: "u1",
      email: "a@b.com",
      password_hash: "scrypt:salt:hash",
      token_hash: "abc123",
    });
    expect(masked.email).toBe("a@b.com");
    expect(masked.password_hash).toBe("[REDACTED]");
    expect(masked.token_hash).toBe("[REDACTED]");

    const files = getProjectTemplate("fullstack-app")
      .createStarterFiles("DB App", new Date().toISOString())
      .map((f) => ({ path: f.path, content: f.content }));
    const migs = discoverMigrationFiles(files);
    expect(migs).toHaveLength(1);
    expect(migs[0]?.hasRollback).toBe(true);
  });

  it("validates npm package names/versions strictly and builds approval-gated install plans", () => {
    expect(validateNpmPackageName("zod").valid).toBe(true);
    expect(validateNpmPackageName("@types/node").valid).toBe(true);
    expect(validateNpmPackageName("--flag").valid).toBe(false);
    expect(validateNpmPackageName("file:../evil").valid).toBe(false);
    expect(validateNpmPackageName("foo; rm -rf /").valid).toBe(false);

    expect(validateNpmVersionRange("^3.24.0").valid).toBe(true);
    expect(validateNpmVersionRange("git+https://evil.com/pkg").valid).toBe(false);
    expect(validateNpmVersionRange("1.0.0 && whoami").valid).toBe(false);

    const plan = buildDependencyInstallPlan("proj-1", [
      {
        path: "package.json",
        content: JSON.stringify({
          name: "demo",
          scripts: { postinstall: "echo pwned" },
          dependencies: { react: "^19.1.0", zod: "^3.24.0" },
        }),
      },
    ]);
    expect(plan.requiresApproval).toBe(true);
    expect(plan.lifecycleScriptsBlocked).toBe(true);
    expect(plan.warnings.some((w) => w.includes("postinstall"))).toBe(true);
    expect(plan.packages.find((p) => p.name === "react")?.alreadyInstalled).toBe(true);
    expect(plan.packages.find((p) => p.name === "zod")?.alreadyInstalled).toBe(false);
  });

  it("excludes .env from AI generation context and builds secret-safe full-stack repair prompts", () => {
    const now = new Date().toISOString();
    const files = getProjectTemplate("fullstack-app").createStarterFiles("AI App", now);
    files.push({
      path: ".env",
      language: "plaintext",
      updatedAt: now,
      content: "SESSION_SECRET=super-secret-do-not-leak",
    });

    const ctx = buildGenerationContext(
      {
        id: "p-1",
        name: "AI App",
        description: "",
        createdAt: now,
        updatedAt: now,
        metadata: {
          templateId: "fullstack-app",
          framework: "React + Node + SQLite",
          schemaVersion: 1,
          tags: [],
        },
        files,
      },
      "Add a /api/profile endpoint"
    );
    expect(ctx.includedFiles).not.toContain(".env");
    expect(ctx.messages[1]?.content).not.toContain("super-secret-do-not-leak");

    const diag = createRuntimeDiagnostic({
      severity: "error",
      category: "api",
      serviceType: "backend",
      method: "POST",
      route: "/api/tasks",
      errorCode: "HTTP_500",
      message: "SQLITE_ERROR with Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJ1c2VyIjoiMSJ9.abcdef1234567890",
      filePath: "backend/src/server.ts",
      line: 42,
      projectId: "p-1",
      runtimeId: "rt-1",
      source: "backend",
    });
    expect(diag.message).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(redactRuntimeText("password=mysecretpass")).toContain("[REDACTED]");

    const prompt = buildAIRepairPrompt([diag], "backend/src/server.ts");
    expect(prompt).toContain("[ERROR / api / backend]");
    expect(prompt).toContain("[POST /api/tasks]");
    expect(prompt).toContain("code=HTTP_500");
  });
});
