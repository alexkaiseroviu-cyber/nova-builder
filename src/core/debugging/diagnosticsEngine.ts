import type { RuntimeDiagnostic } from "../runtime/contracts.js";
import { validateRelativeFilePath } from "../filesystem/pathValidation.js";
import { redactSensitiveText } from "./redaction.js";
import type {
  DiagnosticCategory,
  DiagnosticSeverity,
  DiagnosticSource,
  DiagnosticStatus,
  NormalizedDiagnostic,
  SourceContextSnippet,
  VerificationTestCase,
  VerificationTestSuite,
  VerificationTestSummary,
} from "./contracts.js";

export interface ProjectFileLike {
  path: string;
  content: string;
}

function stableHash(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

/**
 * Strips ANSI escape codes from CLI tool output before parsing.
 */
export function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1B\[[0-9;]*[A-Za-z]/g, "");
}

/**
 * Normalizes a file path extracted from tool output into a safe project-relative path
 * when possible, stripping absolute workspace prefixes and leading "./".
 */
export function normalizeDiagnosticFilePath(
  rawPath: string | undefined,
  workspaceRoot?: string
): string | undefined {
  if (!rawPath) return undefined;
  let cleaned = rawPath.trim().replace(/^file:\/\//i, "").replace(/\\/g, "/");
  if (workspaceRoot) {
    const normRoot = workspaceRoot.replace(/\\/g, "/").replace(/\/+$/, "");
    if (cleaned.startsWith(normRoot + "/")) {
      cleaned = cleaned.slice(normRoot.length + 1);
    }
  }
  // Strip common temp workspace prefixes like /tmp/.../src/foo.ts -> src/foo.ts
  const srcMatch = cleaned.match(/(?:^|\/)((?:src|server|backend|client|app|pages|components|lib|tests?|migrations|scripts|public)\/[^:\s)]+)$/);
  if (cleaned.startsWith("/") && srcMatch?.[1]) {
    cleaned = srcMatch[1];
  } else if (cleaned.startsWith("/")) {
    const lastSeg = cleaned.split("/").pop();
    if (lastSeg && /\.(?:[jt]sx?|mjs|cjs|json|css|html|sql)$/i.test(lastSeg)) {
      cleaned = lastSeg;
    }
  }
  cleaned = cleaned.replace(/^\.\//, "");
  try {
    return validateRelativeFilePath(cleaned, { allowLeadingSlash: false });
  } catch {
    return undefined;
  }
}

export function buildDiagnosticFingerprint(input: {
  category: DiagnosticCategory;
  file?: string;
  line?: number;
  code?: string;
  message: string;
}): string {
  const normalizedMsg = input.message
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/\b\d{13,}\b/g, "<ts>")
    .replace(/0x[0-9a-f]+/gi, "<hex>")
    .trim()
    .slice(0, 180);
  const key = [
    input.category,
    input.file ?? "",
    input.line !== undefined ? String(input.line) : "",
    input.code ?? "",
    normalizedMsg,
  ].join("|");
  return `diag_${stableHash(key)}`;
}

export function extractSourceContext(
  files: readonly ProjectFileLike[],
  filePath: string | undefined,
  line: number | undefined,
  radius = 4
): SourceContextSnippet | undefined {
  if (!filePath) return undefined;
  const target = files.find((f) => f.path === filePath);
  if (!target) return undefined;
  const allLines = target.content.split(/\r?\n/);
  if (allLines.length === 0) return undefined;

  const targetLine = line && line > 0 ? Math.min(line, allLines.length) : 1;
  const startLine = Math.max(1, targetLine - radius);
  const endLine = Math.min(allLines.length, targetLine + radius);

  const lines = [];
  for (let i = startLine; i <= endLine; i += 1) {
    lines.push({
      line: i,
      text: redactSensitiveText(allLines[i - 1] ?? ""),
    });
  }

  return {
    filePath,
    startLine,
    endLine,
    highlightLine: line && line > 0 ? targetLine : undefined,
    lines,
  };
}

export function createNormalizedDiagnostic(
  partial: {
    severity: DiagnosticSeverity;
    category: DiagnosticCategory;
    message: string;
    file?: string;
    line?: number;
    column?: number;
    stackTrace?: string;
    source: DiagnosticSource;
    timestamp?: string;
    status?: DiagnosticStatus;
    code?: string;
    checkId?: string;
  },
  files: readonly ProjectFileLike[] = [],
  workspaceRoot?: string
): NormalizedDiagnostic {
  const safeMessage = redactSensitiveText(partial.message).trim();
  const safeStack = partial.stackTrace
    ? redactSensitiveText(partial.stackTrace).trim()
    : undefined;
  const file = normalizeDiagnosticFilePath(partial.file, workspaceRoot);
  const fingerprint = buildDiagnosticFingerprint({
    category: partial.category,
    file,
    line: partial.line,
    code: partial.code,
    message: safeMessage,
  });

  return {
    id: `${fingerprint}_${stableHash(safeMessage + (partial.timestamp ?? ""))}`,
    fingerprint,
    severity: partial.severity,
    category: partial.category,
    message: safeMessage,
    file,
    line: partial.line,
    column: partial.column,
    stackTrace: safeStack,
    source: partial.source,
    timestamp: partial.timestamp ?? new Date().toISOString(),
    sourceContext: extractSourceContext(files, file, partial.line),
    relatedIds: [],
    status: partial.status ?? "open",
    occurrenceCount: 1,
    code: partial.code,
    checkId: partial.checkId,
  };
}

/**
 * Converts Phase 5/6 RuntimeDiagnostic objects into unified NormalizedDiagnostics.
 */
export function normalizeRuntimeDiagnostics(
  runtimeDiagnostics: readonly RuntimeDiagnostic[],
  files: readonly ProjectFileLike[] = []
): NormalizedDiagnostic[] {
  const categoryMap: Record<string, DiagnosticCategory> = {
    typescript: "typescript",
    vite: "vite",
    build: "build",
    runtime: "runtime",
    promise: "runtime",
    network: "network",
    server: "runtime",
    preview: "preview",
    dependency: "dependency",
    lifecycle: "preview",
    api: "api",
    database: "database",
    migration: "migration",
    auth: "api",
    proxy: "network",
    env: "runtime",
  };

  const sourceMap: Record<string, DiagnosticSource> = {
    server: "runtime",
    compiler: "tsc",
    browser: "browser",
    lifecycle: "preview",
    preview: "preview",
    backend: "backend",
    database: "database",
    proxy: "runtime",
    dependency: "dependency",
  };

  return runtimeDiagnostics.map((rd) =>
    createNormalizedDiagnostic(
      {
        severity: rd.severity,
        category: categoryMap[rd.category] ?? "unknown",
        message: rd.message,
        file: rd.filePath,
        line: rd.line,
        column: rd.column,
        stackTrace: rd.stack,
        source: sourceMap[rd.source] ?? "runtime",
        timestamp: rd.timestamp,
        code: rd.errorCode,
      },
      files
    )
  );
}

/**
 * Parses TypeScript (tsc --noEmit) output.
 */
export function parseTypeScriptOutput(
  output: string,
  files: readonly ProjectFileLike[] = [],
  workspaceRoot?: string,
  checkId?: string
): NormalizedDiagnostic[] {
  const clean = stripAnsi(output);
  const diagnostics: NormalizedDiagnostic[] = [];
  const lines = clean.split(/\r?\n/);

  // Matches: src/App.tsx(12,5): error TS2322: Type 'string' is not assignable...
  // and:     src/App.tsx:12:5 - error TS2322: Type 'string' is not assignable...
  const tscRegex =
    /^(.+?)(?:\((\d+),(\d+)\):|:(\d+):(\d+)\s*-)\s*(error|warning)\s+(TS\d+):\s*(.+)$/;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    const match = line.match(tscRegex);
    if (!match) continue;
    const file = match[1];
    const lineNum = Number(match[2] ?? match[4]);
    const colNum = Number(match[3] ?? match[5]);
    const severity: DiagnosticSeverity = match[6] === "warning" ? "warning" : "error";
    const code = match[7];
    const message = match[8] ?? line;

    diagnostics.push(
      createNormalizedDiagnostic(
        {
          severity,
          category: "typescript",
          message: `${code}: ${message}`,
          file,
          line: Number.isFinite(lineNum) ? lineNum : undefined,
          column: Number.isFinite(colNum) ? colNum : undefined,
          source: "tsc",
          code,
          checkId,
        },
        files,
        workspaceRoot
      )
    );
  }

  return diagnostics;
}

/**
 * Parses ESLint stylish or compact output.
 */
export function parseEslintOutput(
  output: string,
  files: readonly ProjectFileLike[] = [],
  workspaceRoot?: string,
  checkId?: string
): NormalizedDiagnostic[] {
  const clean = stripAnsi(output);
  const diagnostics: NormalizedDiagnostic[] = [];
  const lines = clean.split(/\r?\n/);
  let currentFile: string | undefined;

  const stylishIssue = /^\s+(\d+):(\d+)\s+(error|warning)\s+(.+?)\s{2,}([\w@/-]+)\s*$/;
  const compactIssue = /^(.+?):\s*line\s+(\d+),\s*col\s+(\d+),\s*(Error|Warning)\s*-\s*(.+?)(?:\s+\(([\w@/-]+)\))?$/;

  for (const rawLine of lines) {
    const compact = rawLine.match(compactIssue);
    if (compact) {
      diagnostics.push(
        createNormalizedDiagnostic(
          {
            severity: compact[4]?.toLowerCase() === "warning" ? "warning" : "error",
            category: "lint",
            message: compact[5] ?? rawLine,
            file: compact[1],
            line: Number(compact[2]),
            column: Number(compact[3]),
            source: "eslint",
            code: compact[6],
            checkId,
          },
          files,
          workspaceRoot
        )
      );
      continue;
    }

    const stylish = rawLine.match(stylishIssue);
    if (stylish && currentFile) {
      diagnostics.push(
        createNormalizedDiagnostic(
          {
            severity: stylish[3] === "warning" ? "warning" : "error",
            category: "lint",
            message: stylish[4] ?? rawLine,
            file: currentFile,
            line: Number(stylish[1]),
            column: Number(stylish[2]),
            source: "eslint",
            code: stylish[5],
            checkId,
          },
          files,
          workspaceRoot
        )
      );
      continue;
    }

    const trimmed = rawLine.trim();
    if (
      trimmed &&
      !trimmed.startsWith("✖") &&
      !trimmed.startsWith("Warning:") &&
      /\.(?:[jt]sx?|mjs|cjs)$/.test(trimmed)
    ) {
      currentFile = trimmed;
    }
  }

  return diagnostics;
}

/**
 * Parses Node built-in test runner (node --test) and Vitest output into
 * structured test suites and NormalizedDiagnostics.
 */
export function parseTestRunnerOutput(
  output: string,
  runner: "vitest" | "node_test",
  files: readonly ProjectFileLike[] = [],
  workspaceRoot?: string,
  checkId?: string
): { summary: VerificationTestSummary; diagnostics: NormalizedDiagnostic[] } {
  const clean = stripAnsi(output);
  const diagnostics: NormalizedDiagnostic[] = [];
  const tests: VerificationTestCase[] = [];

  if (runner === "vitest") {
    // Try JSON block if Vitest ran with --reporter=json
    const jsonStart = clean.indexOf('{"numTotalTestSuites":');
    if (jsonStart !== -1) {
      try {
        const parsed = JSON.parse(clean.slice(jsonStart)) as {
          testResults?: Array<{
            name?: string;
            status?: string;
            assertionResults?: Array<{
              fullName?: string;
              title?: string;
              status?: string;
              duration?: number;
              failureMessages?: string[];
            }>;
          }>;
        };
        const suites: VerificationTestSuite[] = [];
        let total = 0;
        let passed = 0;
        let failed = 0;
        let skipped = 0;

        for (const tr of parsed.testResults ?? []) {
          const suiteFile = normalizeDiagnosticFilePath(tr.name, workspaceRoot);
          const suiteTests: VerificationTestCase[] = [];
          let sPass = 0;
          let sFail = 0;
          let sSkip = 0;

          for (const ar of tr.assertionResults ?? []) {
            total += 1;
            const status =
              ar.status === "passed"
                ? "passed"
                : ar.status === "failed"
                  ? "failed"
                  : "skipped";
            if (status === "passed") {
              passed += 1;
              sPass += 1;
            } else if (status === "failed") {
              failed += 1;
              sFail += 1;
              const failMsg = (ar.failureMessages ?? []).join("\n").trim() || "Test failed";
              const loc = extractFileLocationFromStack(failMsg, workspaceRoot);
              diagnostics.push(
                createNormalizedDiagnostic(
                  {
                    severity: "error",
                    category: "test",
                    message: `Test failed: ${ar.fullName || ar.title || "unnamed"} — ${failMsg.split("\n")[0]}`,
                    file: loc.file ?? suiteFile,
                    line: loc.line,
                    column: loc.column,
                    stackTrace: failMsg,
                    source: "vitest",
                    checkId,
                  },
                  files,
                  workspaceRoot
                )
              );
              suiteTests.push({
                name: ar.fullName || ar.title || "unnamed",
                status,
                durationMs: ar.duration,
                file: loc.file ?? suiteFile,
                line: loc.line,
                errorMessage: failMsg.split("\n")[0],
                stackTrace: failMsg,
              });
              continue;
            } else {
              skipped += 1;
              sSkip += 1;
            }
            suiteTests.push({
              name: ar.fullName || ar.title || "unnamed",
              status,
              durationMs: ar.duration,
              file: suiteFile,
            });
          }

          suites.push({
            name: suiteFile ?? tr.name ?? "suite",
            file: suiteFile,
            status: sFail > 0 ? "failed" : sPass > 0 ? "passed" : "skipped",
            passed: sPass,
            failed: sFail,
            skipped: sSkip,
            tests: suiteTests,
          });
        }

        return {
          summary: { total, passed, failed, skipped, suites },
          diagnostics,
        };
      } catch {
        // Fallback to text parser below
      }
    }
  }

  // Parse TAP / spec lines from node --test or Vitest text output
  const lines = clean.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";

    // TAP: "ok 1 - adds numbers" or "not ok 2 - fails gracefully"
    const tapMatch = line.match(/^\s*(ok|not ok)\s+\d+\s*-\s*(.+)$/);
    if (tapMatch) {
      const ok = tapMatch[1] === "ok";
      const name = tapMatch[2]?.trim() ?? "test";
      const isSkipped = /#\s*SKIP/i.test(name);
      const status = isSkipped ? "skipped" : ok ? "passed" : "failed";

      let errorMessage: string | undefined;
      let stackTrace: string | undefined;
      if (status === "failed") {
        const block: string[] = [];
        for (let j = i + 1; j < Math.min(lines.length, i + 25); j += 1) {
          const next = lines[j] ?? "";
          if (/^\s*(ok|not ok)\s+\d+/.test(next) || /^1\.\.\d+/.test(next)) break;
          block.push(next);
          if (!errorMessage && /^\s*error:\s*(.+)/i.test(next)) {
            errorMessage = next.replace(/^\s*error:\s*/i, "").replace(/^['"]|['"]$/g, "").trim();
          }
          if (!errorMessage && /^\s*message:\s*(.+)/i.test(next)) {
            errorMessage = next.replace(/^\s*message:\s*/i, "").replace(/^['"]|['"]$/g, "").trim();
          }
        }
        stackTrace = block.join("\n").trim() || undefined;
        const loc = extractFileLocationFromStack(stackTrace ?? "", workspaceRoot);
        diagnostics.push(
          createNormalizedDiagnostic(
            {
              severity: "error",
              category: "test",
              message: `Test failed: ${name}${errorMessage ? ` — ${errorMessage}` : ""}`,
              file: loc.file,
              line: loc.line,
              column: loc.column,
              stackTrace,
              source: runner,
              checkId,
            },
            files,
            workspaceRoot
          )
        );
      }

      tests.push({
        name,
        status,
        errorMessage,
        stackTrace,
      });
      continue;
    }

    // Spec format: "✔ adds numbers (1.2ms)" or "✖ fails gracefully (2.3ms)" or "FAIL ..."
    const specMatch = line.match(/^\s*(✔|✓|✖|×|FAIL|PASS)\s+(.+?)(?:\s+\(([\d.]+)m?s\))?$/);
    if (specMatch) {
      const symbol = specMatch[1];
      const name = specMatch[2]?.trim() ?? "test";
      const ok = symbol === "✔" || symbol === "✓" || symbol === "PASS";
      const durationMs = specMatch[3] ? Number(specMatch[3]) : undefined;
      if (!ok) {
        const contextLines = lines.slice(i, Math.min(lines.length, i + 12)).join("\n");
        const loc = extractFileLocationFromStack(contextLines, workspaceRoot);
        diagnostics.push(
          createNormalizedDiagnostic(
            {
              severity: "error",
              category: "test",
              message: `Test failed: ${name}`,
              file: loc.file,
              line: loc.line,
              column: loc.column,
              stackTrace: contextLines,
              source: runner,
              checkId,
            },
            files,
            workspaceRoot
          )
        );
      }
      tests.push({
        name,
        status: ok ? "passed" : "failed",
        durationMs,
      });
    }
  }

  // Fallback: check summary counters if individual lines weren't captured
  let passed = tests.filter((t) => t.status === "passed").length;
  let failed = tests.filter((t) => t.status === "failed").length;
  let skipped = tests.filter((t) => t.status === "skipped").length;
  let total = tests.length;

  if (total === 0) {
    const passCount = clean.match(/#\s*pass\s+(\d+)/i)?.[1];
    const failCount = clean.match(/#\s*fail\s+(\d+)/i)?.[1];
    const skipCount = clean.match(/#\s*skipped\s+(\d+)/i)?.[1];
    if (passCount || failCount) {
      passed = Number(passCount ?? 0);
      failed = Number(failCount ?? 0);
      skipped = Number(skipCount ?? 0);
      total = passed + failed + skipped;
    }
  }

  const suites: VerificationTestSuite[] =
    tests.length > 0
      ? [
          {
            name: runner === "vitest" ? "Vitest Suite" : "Node Test Suite",
            status: failed > 0 ? "failed" : passed > 0 ? "passed" : "skipped",
            passed,
            failed,
            skipped,
            tests,
          },
        ]
      : [];

  return {
    summary: { total, passed, failed, skipped, suites },
    diagnostics,
  };
}

export function extractFileLocationFromStack(
  text: string,
  workspaceRoot?: string
): { file?: string; line?: number; column?: number } {
  const patterns = [
    /\(([^()\s]+\.(?:[jt]sx?|mjs|cjs|json|css|html|sql)):(\d+):(\d+)\)/,
    /at\s+([^\s()]+\.(?:[jt]sx?|mjs|cjs|json|css|html|sql)):(\d+):(\d+)/,
    /([^\s'":()]+\.(?:[jt]sx?|mjs|cjs|json|css|html|sql)):(\d+)(?::(\d+))?/,
  ];

  for (const regex of patterns) {
    const m = text.match(regex);
    if (m?.[1]) {
      const normalized = normalizeDiagnosticFilePath(m[1], workspaceRoot);
      if (normalized) {
        return {
          file: normalized,
          line: m[2] ? Number(m[2]) : undefined,
          column: m[3] ? Number(m[3]) : undefined,
        };
      }
    }
  }
  return {};
}

/**
 * Parses generic build/runtime/dependency/database/Vite errors from stdout/stderr
 * when specialized parsers don't find structured lines.
 */
export function parseGenericToolOutput(
  output: string,
  options: {
    defaultCategory: DiagnosticCategory;
    defaultSource: DiagnosticSource;
    checkId?: string;
    workspaceRoot?: string;
  },
  files: readonly ProjectFileLike[] = []
): NormalizedDiagnostic[] {
  const clean = stripAnsi(output).trim();
  if (!clean) return [];

  const diagnostics: NormalizedDiagnostic[] = [];
  const lines = clean.split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const line = (lines[i] ?? "").trim();
    if (!line) continue;

    // Dependency / module resolution error
    if (
      /Cannot find (?:module|package)|ERR_MODULE_NOT_FOUND|Failed to resolve import/i.test(line)
    ) {
      const context = lines.slice(Math.max(0, i - 1), Math.min(lines.length, i + 6)).join("\n");
      const loc = extractFileLocationFromStack(context, options.workspaceRoot);
      diagnostics.push(
        createNormalizedDiagnostic(
          {
            severity: "error",
            category: "dependency",
            message: line,
            file: loc.file,
            line: loc.line,
            column: loc.column,
            stackTrace: context,
            source: "dependency",
            checkId: options.checkId,
          },
          files,
          options.workspaceRoot
        )
      );
      continue;
    }

    // SyntaxError / ReferenceError / TypeError / SQLITE_ERROR / AssertionError
    if (
      /^(?:SyntaxError|ReferenceError|TypeError|RangeError|Error|AssertionError|SQLITE_ERROR|AggregateError):/i.test(
        line
      ) ||
      /\[vite\]|esbuild|RollupError|Build failed/i.test(line)
    ) {
      const context = lines.slice(i, Math.min(lines.length, i + 8)).join("\n");
      const loc = extractFileLocationFromStack(context, options.workspaceRoot);
      const category: DiagnosticCategory = /SQLITE|migration|syntax error.*near/i.test(line)
        ? "database"
        : /vite|rollup/i.test(line)
          ? "vite"
          : options.defaultCategory;
      diagnostics.push(
        createNormalizedDiagnostic(
          {
            severity: "error",
            category,
            message: line,
            file: loc.file,
            line: loc.line,
            column: loc.column,
            stackTrace: context,
            source: options.defaultSource,
            checkId: options.checkId,
          },
          files,
          options.workspaceRoot
        )
      );
    }
  }

  // If process failed with output but no specific pattern matched, capture the first non-empty error block
  if (diagnostics.length === 0) {
    const firstMeaningful =
      lines.find((l) => /error|fail|exception/i.test(l)) ?? lines[0] ?? "Check failed";
    const loc = extractFileLocationFromStack(clean, options.workspaceRoot);
    diagnostics.push(
      createNormalizedDiagnostic(
        {
          severity: "error",
          category: options.defaultCategory,
          message: firstMeaningful.trim().slice(0, 300),
          file: loc.file,
          line: loc.line,
          column: loc.column,
          stackTrace: clean.slice(0, 2000),
          source: options.defaultSource,
          checkId: options.checkId,
        },
        files,
        options.workspaceRoot
      )
    );
  }

  return diagnostics;
}

/**
 * Deduplicates equivalent diagnostics by fingerprint, increments occurrenceCount,
 * and links related diagnostics (same file or shared dependency/build root cause).
 */
export function groupAndDeduplicateDiagnostics(
  diagnostics: readonly NormalizedDiagnostic[]
): NormalizedDiagnostic[] {
  const byFingerprint = new Map<string, NormalizedDiagnostic>();

  for (const diag of diagnostics) {
    const existing = byFingerprint.get(diag.fingerprint);
    if (existing) {
      existing.occurrenceCount += diag.occurrenceCount;
      if (!existing.stackTrace && diag.stackTrace) {
        existing.stackTrace = diag.stackTrace;
      }
      if (!existing.sourceContext && diag.sourceContext) {
        existing.sourceContext = diag.sourceContext;
      }
      if (diag.timestamp > existing.timestamp) {
        existing.timestamp = diag.timestamp;
      }
      continue;
    }
    byFingerprint.set(diag.fingerprint, {
      ...diag,
      relatedIds: [...diag.relatedIds],
    });
  }

  const result = Array.from(byFingerprint.values());

  // Link diagnostics sharing the same file so UI & AI can spot cascading errors
  const byFile = new Map<string, NormalizedDiagnostic[]>();
  for (const d of result) {
    if (!d.file) continue;
    const list = byFile.get(d.file) ?? [];
    list.push(d);
    byFile.set(d.file, list);
  }

  for (const group of byFile.values()) {
    if (group.length <= 1) continue;
    for (const d of group) {
      for (const peer of group) {
        if (peer.id !== d.id && !d.relatedIds.includes(peer.id)) {
          d.relatedIds.push(peer.id);
        }
      }
    }
  }

  // Sort: errors first, then warnings, then info; newest first within same severity
  const rank: Record<DiagnosticSeverity, number> = { error: 0, warning: 1, info: 2 };
  result.sort((a, b) => {
    const r = rank[a.severity] - rank[b.severity];
    if (r !== 0) return r;
    return b.timestamp.localeCompare(a.timestamp);
  });

  return result;
}
