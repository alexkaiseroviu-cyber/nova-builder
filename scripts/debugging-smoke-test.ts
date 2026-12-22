import type { AddressInfo } from "node:net";
import { createGatewayServer } from "../gateway/server.js";
import { analyzeRootCause, type DebugAIClient } from "../src/core/debugging/aiDebugger.js";
import {
  applyFixAtomically,
  captureBaselineHashes,
} from "../src/core/debugging/fixApplicator.js";
import type { VerificationRunSummary } from "../src/core/debugging/contracts.js";
import type { ProjectFile } from "../src/core/projects/models.js";

async function main() {
  const {
    server,
    runtimeManager,
    buildEngine,
    postgresAdapter,
    gitManager,
    verificationRunner,
  } = createGatewayServer({ host: "127.0.0.1", port: 0 });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  const baseUrl = "http://127.0.0.1:" + port;
  console.log("[smoke:debugging] Gateway listening at " + baseUrl);

  try {
    let projectFiles: ProjectFile[] = [
      {
        path: "src/pricing.mjs",
        content:
          "export function calculateTotal(price, taxRate) {\n  return price - price * taxRate;\n}\n",
        language: "javascript",
        updatedAt: new Date().toISOString(),
      },
      {
        path: "tests/pricing.test.mjs",
        content: [
          'import test from "node:test";',
          'import assert from "node:assert/strict";',
          'import { calculateTotal } from "../src/pricing.mjs";',
          'test("calculates price with tax", () => {',
          "  assert.equal(calculateTotal(100, 0.1), 110);",
          "});",
        ].join("\n"),
        language: "javascript",
        updatedAt: new Date().toISOString(),
      },
      {
        path: "migrations/001_orders.sql",
        content: "CREATE TABLE orders (id INTEGER PRIMARY KEY, total REAL NOT NULL);\n",
        language: "sql",
        updatedAt: new Date().toISOString(),
      },
    ];

    const runVerification = async (files: ProjectFile[]): Promise<VerificationRunSummary> => {
      const res = await fetch(baseUrl + "/api/verification/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: "smoke-debug-project",
          files: files.map((f) => ({ path: f.path, content: f.content })),
          mode: "all",
        }),
      });
      if (!res.ok) {
        throw new Error("Verification HTTP " + res.status + ": " + (await res.text()));
      }
      return (await res.json()) as VerificationRunSummary;
    };

    const initialRun = await runVerification(projectFiles);
    if (initialRun.overallStatus === "passed" || initialRun.diagnostics.length === 0) {
      throw new Error("Expected initial verification run to detect real test failure.");
    }
    console.log(
      "[smoke:debugging] Step 1-2 OK: Detected " +
        initialRun.diagnostics.length +
        " real diagnostic(s) (status=" +
        initialRun.overallStatus +
        ")."
    );

    const deterministicMockAI: DebugAIClient = {
      async generate() {
        return {
          providerId: "mock-deterministic",
          model: "nova-debug-test-v1",
          content: JSON.stringify({
            rootCauseSummary: "calculateTotal subtracts tax instead of adding it.",
            explanation:
              "src/pricing.mjs computes price - price * taxRate (90) instead of price + price * taxRate (110).",
            confidence: "high",
            evidence: [
              "tests/pricing.test.mjs expects calculateTotal(100, 0.1) === 110",
              "src/pricing.mjs line 2 uses subtraction (-)",
            ],
            affectedFiles: ["src/pricing.mjs"],
            affectedSymbols: ["calculateTotal"],
            rootDiagnosticIds: initialRun.diagnostics.map((d) => d.id),
            cascadingDiagnosticIds: [],
            suggestedChecks: ["test", "db_migration"],
            warnings: [],
            proposedFixes: [
              {
                path: "src/pricing.mjs",
                action: "update",
                content:
                  "export function calculateTotal(price, taxRate) {\n  return price + price * taxRate;\n}\n",
                rationale: "Add tax to base price instead of subtracting it.",
              },
            ],
          }),
        };
      },
    };

    const baselineHashes = captureBaselineHashes(projectFiles);
    const diagnosis = await analyzeRootCause({
      client: deterministicMockAI,
      providerId: "mock-deterministic",
      model: "nova-debug-test-v1",
      projectName: "Pricing Smoke Demo",
      diagnostics: initialRun.diagnostics,
      projectFiles,
    });
    if (diagnosis.proposedFixes.length !== 1) {
      throw new Error("Expected 1 proposed fix from AI diagnosis.");
    }
    console.log(
      '[smoke:debugging] Step 3-4 OK: AI diagnosed "' +
        diagnosis.rootCauseSummary +
        '" (' +
        diagnosis.confidence +
        " confidence)."
    );

    const applied = applyFixAtomically({
      currentFiles: projectFiles,
      diagnosisId: diagnosis.id,
      summary: diagnosis.rootCauseSummary,
      patches: diagnosis.proposedFixes,
      baselineHashes,
    });
    if (!applied.ok || !applied.record) {
      throw new Error("Atomic apply failed: " + applied.errors.join("; "));
    }
    projectFiles = applied.files;
    console.log("[smoke:debugging] Step 5 OK: Applied fix atomically (snapshot saved).");

    const finalRun = await runVerification(projectFiles);
    if (finalRun.overallStatus !== "passed" || finalRun.diagnostics.length !== 0) {
      throw new Error(
        "Expected final verification to pass, got status=" +
          finalRun.overallStatus +
          " diagnostics=" +
          finalRun.diagnostics.length
      );
    }
    console.log(
      "[smoke:debugging] Step 6-7 OK: Final verification PASSED (" +
        finalRun.counts.passed +
        "/" +
        finalRun.checks.length +
        " checks passed, 0 diagnostics)."
    );
    console.log("[smoke:debugging] All end-to-end AI Debugging & Verification checks PASSED.");
  } finally {
    verificationRunner.disposeAll();
    buildEngine.disposeAll();
    gitManager.disposeAll();
    await Promise.allSettled([runtimeManager.shutdownAll(), postgresAdapter.disposeAll()]);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

main().catch((err) => {
  console.error("[smoke:debugging] FAILED:", err);
  process.exit(1);
});
