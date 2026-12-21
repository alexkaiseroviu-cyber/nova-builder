// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import { createGatewayServer } from "../../gateway/server.js";
import { VerificationRunner } from "../../gateway/verification/verificationRunner.js";
import {
  detectVerificationChecks,
  selectRelevantChecks,
} from "../../gateway/verification/checkDetector.js";

describe("Phase 10 — Verification Runner & Gateway Routes", () => {
  const runnersToDispose: VerificationRunner[] = [];

  afterEach(() => {
    while (runnersToDispose.length > 0) {
      runnersToDispose.pop()?.disposeAll();
    }
  });

  it("detects and selects relevant checks cleanly", () => {
    const files = [
      { path: "src/index.ts", content: "export const x: number = 1;\n" },
      { path: "tests/app.test.mjs", content: 'import test from "node:test"; test("ok", () => {});\n' },
      { path: "migrations/001_init.sql", content: "CREATE TABLE items (id INTEGER PRIMARY KEY);\n" },
    ];
    const detected = detectVerificationChecks(files);
    expect(detected.some((c) => c.kind === "typecheck")).toBe(true);
    expect(detected.some((c) => c.kind === "test")).toBe(true);
    expect(detected.some((c) => c.kind === "db_migration")).toBe(true);

    const sqlRelevant = selectRelevantChecks(detected, {
      mode: "relevant",
      changedFiles: ["migrations/001_init.sql"],
    });
    expect(sqlRelevant.map((c) => c.kind)).toEqual(["db_migration"]);
  });

  it("executes real node tests, catches real failures, scrubs host secrets, and validates SQL migrations", async () => {
    const fakeHostSecret = "sk-supersecret-host-key-99999999";
    const runner = new VerificationRunner({
      hostEnv: {
        ...process.env,
        OPENAI_API_KEY: fakeHostSecret,
      },
    });
    runnersToDispose.push(runner);

    const failingFiles = [
      {
        path: "src/math.mjs",
        content: "export function add(a, b) { return a - b; }\n",
      },
      {
        path: "tests/math.test.mjs",
        content: [
          'import test from "node:test";',
          'import assert from "node:assert/strict";',
          'import { add } from "../src/math.mjs";',
          'test("env does not leak host API key", () => {',
          '  assert.equal(process.env.OPENAI_API_KEY, undefined);',
          "});",
          'test("adds numbers", () => {',
          "  assert.equal(add(2, 3), 5);",
          "});",
        ].join("\n"),
      },
      {
        path: "migrations/001_bad.sql",
        content: "CREAT TABLE broken_sql (id INT);\n",
      },
    ];

    const failRun = await runner.runVerification({
      projectId: "verify-proj-1",
      files: failingFiles,
      mode: "all",
    });

    expect(failRun.overallStatus).toBe("partial");
    const testCheck = failRun.checks.find((c) => c.kind === "test");
    expect(testCheck?.status).toBe("failed");
    expect(testCheck?.testSummary?.passed).toBe(1);
    expect(testCheck?.testSummary?.failed).toBe(1);
    expect(testCheck?.stdout).not.toContain(fakeHostSecret);

    const dbCheck = failRun.checks.find((c) => c.kind === "db_migration");
    expect(dbCheck?.status).toBe("failed");
    expect(dbCheck?.diagnostics[0]?.category).toBe("migration");

    const passingFiles = [
      {
        path: "src/math.mjs",
        content: "export function add(a, b) { return a + b; }\n",
      },
      failingFiles[1]!,
      {
        path: "migrations/001_bad.sql",
        content: "CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT);\n",
      },
    ];

    const passRun = await runner.runVerification({
      projectId: "verify-proj-1",
      files: passingFiles,
      mode: "all",
    });

    expect(passRun.overallStatus).toBe("passed");
    expect(passRun.diagnostics).toHaveLength(0);
    expect(runner.getHistory("verify-proj-1")).toHaveLength(2);
  });

  it("enforces timeout on runaway tests and blocks path traversal / secret .env files", async () => {
    const runner = new VerificationRunner();
    runnersToDispose.push(runner);

    const runaway = await runner.runVerification({
      projectId: "timeout-proj",
      files: [
        {
          path: "tests/hang.test.mjs",
          content: [
            'import test from "node:test";',
            'test("hangs", async () => { await new Promise((r) => setTimeout(r, 15000)); });',
          ].join("\n"),
        },
      ],
      mode: "all",
      timeoutMs: 1200,
    });

    expect(runaway.checks[0]?.status).toBe("timed_out");
    expect(runaway.overallStatus).toBe("failed");

    await expect(
      runner.runVerification({
        projectId: "evil-proj",
        files: [{ path: "../outside.mjs", content: "console.log(1);" }],
      })
    ).rejects.toThrow();

    await expect(
      runner.runVerification({
        projectId: "secret-proj",
        files: [{ path: ".env", content: "OPENAI_API_KEY=sk-test" }],
      })
    ).rejects.toThrow();
  });

  it("serves /api/verification/* routes over HTTP via gateway server", async () => {
    const { server, verificationRunner, runtimeManager, buildEngine, postgresAdapter, gitManager } =
      createGatewayServer({ host: "127.0.0.1", port: 0 });
    runnersToDispose.push(verificationRunner);

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;
    const baseUrl = "http://127.0.0.1:" + port;

    try {
      const files = [
        { path: "src/sum.mjs", content: "export const sum = (a, b) => a + b;\n" },
        {
          path: "tests/sum.test.mjs",
          content:
            'import test from "node:test"; import assert from "node:assert/strict"; import { sum } from "../src/sum.mjs"; test("sum", () => assert.equal(sum(4, 5), 9));\n',
        },
      ];

      const detectRes = await fetch(baseUrl + "/api/verification/detect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: "gw-test", files }),
      });
      expect(detectRes.status).toBe(200);
      const detected = (await detectRes.json()) as { checks: Array<{ id: string }> };
      expect(detected.checks.some((c) => c.id === "test")).toBe(true);

      const runRes = await fetch(baseUrl + "/api/verification/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: "gw-test", files, mode: "all" }),
      });
      expect(runRes.status).toBe(200);
      const runSummary = (await runRes.json()) as { overallStatus: string };
      expect(runSummary.overallStatus).toBe("passed");

      const histRes = await fetch(baseUrl + "/api/verification/history?projectId=gw-test");
      expect(histRes.status).toBe(200);
      const hist = (await histRes.json()) as { runs: unknown[] };
      expect(hist.runs.length).toBeGreaterThanOrEqual(1);
    } finally {
      buildEngine.disposeAll();
      gitManager.disposeAll();
      await Promise.allSettled([runtimeManager.shutdownAll(), postgresAdapter.disposeAll()]);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
