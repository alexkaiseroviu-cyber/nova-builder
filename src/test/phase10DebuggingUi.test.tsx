import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DebugVerificationPanel } from "../components/debugging/DebugVerificationPanel";
import type { GatewayAIClient } from "../core/ai/gatewayClient";
import type { VerificationRunSummary } from "../core/debugging/contracts";
import type { VerificationClient } from "../core/debugging/verificationClient";
import type { ProjectFile } from "../core/projects/models";
import { DEFAULT_APP_SETTINGS } from "../core/settings/models";

const FILES: ProjectFile[] = [
  {
    path: "src/math.mjs",
    content: "export function add(a, b) { return a - b; }\n",
    language: "javascript",
    updatedAt: "2026-12-21T00:00:00.000Z",
  },
];

describe("Phase 10 — DebugVerificationPanel UI", () => {
  it("runs verification, shows diagnostics, analyzes root cause, inspects diff, applies fix, and reverts", async () => {
    const user = userEvent.setup();
    const failRun: VerificationRunSummary = {
      runId: "vrun_fail",
      projectId: "proj-ui",
      mode: "relevant",
      overallStatus: "failed",
      startedAt: "2026-12-21T00:00:00.000Z",
      finishedAt: "2026-12-21T00:00:01.000Z",
      durationMs: 120,
      checks: [
        {
          checkId: "test",
          kind: "test",
          label: "Automated Tests (Node Test Runner)",
          status: "failed",
          exitCode: 1,
          durationMs: 120,
          summary: "Failed (1 failed, 0 passed)",
          stdout: "not ok 1 - adds numbers",
          stderr: "",
          diagnostics: [
            {
              id: "d_test_1",
              fingerprint: "fp_1",
              severity: "error",
              category: "test",
              message: "Test failed: adds numbers — Expected 5, got -1",
              file: "src/math.mjs",
              line: 1,
              source: "node_test",
              timestamp: "2026-12-21T00:00:01.000Z",
              relatedIds: [],
              status: "open",
              occurrenceCount: 1,
            },
          ],
          startedAt: "2026-12-21T00:00:00.000Z",
          finishedAt: "2026-12-21T00:00:01.000Z",
        },
      ],
      diagnostics: [
        {
          id: "d_test_1",
          fingerprint: "fp_1",
          severity: "error",
          category: "test",
          message: "Test failed: adds numbers — Expected 5, got -1",
          file: "src/math.mjs",
          line: 1,
          source: "node_test",
          timestamp: "2026-12-21T00:00:01.000Z",
          relatedIds: [],
          status: "open",
          occurrenceCount: 1,
        },
      ],
      counts: { passed: 0, failed: 1, skipped: 0, timedOut: 0, canceled: 0, unverified: 0 },
    };

    const passRun: VerificationRunSummary = {
      ...failRun,
      runId: "vrun_pass",
      overallStatus: "passed",
      checks: [
        {
          ...failRun.checks[0]!,
          status: "passed",
          exitCode: 0,
          summary: "Passed (1/1 tests passed)",
          diagnostics: [],
        },
      ],
      diagnostics: [],
      counts: { passed: 1, failed: 0, skipped: 0, timedOut: 0, canceled: 0, unverified: 0 },
    };

    const runVerificationMock = vi
      .fn()
      .mockResolvedValueOnce(failRun)
      .mockResolvedValueOnce(passRun);

    const mockVerificationClient = {
      detectChecks: vi.fn().mockResolvedValue({ checks: [] }),
      getHistory: vi.fn().mockResolvedValue({ runs: [] }),
      runVerification: runVerificationMock,
      cancelVerification: vi.fn().mockResolvedValue({ canceled: true }),
      getStatus: vi.fn(),
    } as unknown as VerificationClient;

    const mockGatewayClient = {
      generate: vi.fn().mockResolvedValue({
        providerId: "openai",
        model: "gpt-4.1",
        content: JSON.stringify({
          rootCauseSummary: "add() uses subtraction instead of addition",
          explanation: "Line 1 returns a - b instead of a + b.",
          confidence: "high",
          evidence: ["src/math.mjs:1 returns a - b"],
          affectedFiles: ["src/math.mjs"],
          affectedSymbols: ["add"],
          rootDiagnosticIds: ["d_test_1"],
          cascadingDiagnosticIds: [],
          suggestedChecks: ["test"],
          warnings: [],
          proposedFixes: [
            {
              path: "src/math.mjs",
              action: "update",
              content: "export function add(a, b) { return a + b; }\n",
              rationale: "Change subtraction to addition.",
            },
          ],
        }),
      }),
    } as unknown as GatewayAIClient;

    const onJumpToFile = vi.fn();
    const onInspectDiff = vi.fn();
    const onCommitProjectFiles = vi.fn().mockResolvedValue(undefined);

    render(
      <DebugVerificationPanel
        projectId="proj-ui"
        projectName="Math Demo"
        files={FILES}
        runtimeDiagnostics={[]}
        settings={DEFAULT_APP_SETTINGS}
        gatewayReachable={true}
        gatewayClient={mockGatewayClient}
        verificationClient={mockVerificationClient}
        onJumpToFile={onJumpToFile}
        onInspectDiff={onInspectDiff}
        onCommitProjectFiles={onCommitProjectFiles}
      />
    );

    await user.click(screen.getByRole("button", { name: /Run Relevant/i }));
    await waitFor(() => {
      expect(screen.getByText(/Test failed: adds numbers/i)).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /src\/math\.mjs:1/i }));
    expect(onJumpToFile).toHaveBeenCalledWith("src/math.mjs", 1);

    await user.click(screen.getByRole("button", { name: /Analyze Root Cause/i }));
    await waitFor(() => {
      expect(
        screen.getByText(/add\(\) uses subtraction instead of addition/i)
      ).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /Inspect Diff/i }));
    expect(onInspectDiff).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /Approve & Apply Fix/i }));
    await waitFor(() => {
      expect(onCommitProjectFiles).toHaveBeenCalledTimes(1);
      expect(
        screen.getByText(/Fix applied and verified: all executed checks passed/i)
      ).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /^Revert$/i }));
    await waitFor(() => {
      expect(onCommitProjectFiles).toHaveBeenCalledTimes(2);
    });
  });
});
