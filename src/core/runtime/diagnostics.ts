import type {
  RuntimeDiagnostic,
  RuntimeDiagnosticCategory,
  RuntimeDiagnosticSeverity,
  RuntimeDiagnosticSource,
  RuntimeServiceType,
} from "./contracts.js";

export const MAX_RUNTIME_DIAGNOSTICS = 200;
export const MAX_RUNTIME_LOGS = 500;

const SECRET_PATTERNS: readonly RegExp[] = [
  /sk-[A-Za-z0-9_-]{16,}/g,
  /sk-ant-[A-Za-z0-9_-]{16,}/g,
  /AIza[0-9A-Za-z_-]{20,}/g,
  /nvapi-[A-Za-z0-9_-]{16,}/g,
  /ghp_[A-Za-z0-9]{20,}/g,
  /(Bearer\s+)[A-Za-z0-9._-]{12,}/gi,
  /(password["']?\s*[:=]\s*["']?)[^"',\s}]+/gi,
  /(session[_-]?secret["']?\s*[:=]\s*["']?)[^"',\s}]+/gi,
  /(nova_session=)[^;\s]+/gi,
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
];

export function redactRuntimeText(
  text: string,
  extraSecrets: readonly string[] = []
): string {
  let out = text;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (_match, prefix?: string) =>
      prefix ? `${prefix}[REDACTED]` : "[REDACTED]"
    );
  }
  for (const secret of extraSecrets) {
    if (secret && secret.length >= 6) {
      out = out.split(secret).join("[REDACTED]");
    }
  }
  return out;
}

export function normalizeWorkspacePath(
  rawPath: string | undefined,
  workspaceRoot?: string
): string | undefined {
  if (!rawPath) return undefined;
  let cleaned = rawPath.trim().replace(/\\/g, "/");
  if (workspaceRoot) {
    const normRoot = workspaceRoot.replace(/\\/g, "/").replace(/\/+$/, "");
    if (cleaned.startsWith(normRoot + "/")) {
      cleaned = cleaned.slice(normRoot.length + 1);
    }
  }
  cleaned = cleaned.replace(/^https?:\/\/[^/]+\//i, "");
  cleaned = cleaned.replace(/^\/+/, "");
  const qIdx = cleaned.indexOf("?");
  if (qIdx !== -1) cleaned = cleaned.slice(0, qIdx);
  if (!cleaned || cleaned.includes("..") || cleaned.startsWith("__nova_")) {
    return undefined;
  }
  return cleaned;
}

/**
 * Extracts real file/line/column location from compiler or stack trace text.
 * Never fabricates locations when none exist.
 */
export function extractLocationFromText(
  text: string,
  workspaceRoot?: string
): { filePath?: string; line?: number; column?: number } {
  const colonMatch = text.match(
    /([A-Za-z0-9_./-]+\.(?:tsx|ts|jsx|js|mjs|css|html|json|sql)):(\d+)(?::(\d+))?/
  );
  if (colonMatch?.[1] && colonMatch[2]) {
    const filePath = normalizeWorkspacePath(colonMatch[1], workspaceRoot);
    const line = Number(colonMatch[2]);
    const column = colonMatch[3] ? Number(colonMatch[3]) : undefined;
    if (filePath && Number.isInteger(line) && line > 0) {
      return {
        filePath,
        line,
        column: column && Number.isInteger(column) && column > 0 ? column : undefined,
      };
    }
  }
  return {};
}

export function createRuntimeDiagnostic(input: {
  id?: string;
  timestamp?: string;
  severity: RuntimeDiagnosticSeverity;
  category: RuntimeDiagnosticCategory;
  message: string;
  projectId: string;
  runtimeId: string | null;
  serviceType?: RuntimeServiceType;
  filePath?: string;
  line?: number;
  column?: number;
  method?: string;
  route?: string;
  errorCode?: string;
  correlationId?: string;
  stack?: string;
  source: RuntimeDiagnosticSource;
  workspaceRoot?: string;
  extraSecrets?: readonly string[];
}): RuntimeDiagnostic {
  const safeMessage = redactRuntimeText(
    input.message,
    input.extraSecrets
  ).slice(0, 4000);
  const safeStack = input.stack
    ? redactRuntimeText(input.stack, input.extraSecrets).slice(0, 8000)
    : undefined;

  let filePath = normalizeWorkspacePath(input.filePath, input.workspaceRoot);
  let line = input.line && input.line > 0 ? input.line : undefined;
  let column = input.column && input.column > 0 ? input.column : undefined;

  if (!filePath) {
    const extracted = extractLocationFromText(
      `${safeMessage}\n${safeStack ?? ""}`,
      input.workspaceRoot
    );
    filePath = extracted.filePath;
    line = line ?? extracted.line;
    column = column ?? extracted.column;
  }

  return {
    id:
      input.id ??
      `diag-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    timestamp: input.timestamp ?? new Date().toISOString(),
    severity: input.severity,
    category: input.category,
    message: safeMessage,
    projectId: input.projectId,
    runtimeId: input.runtimeId,
    ...(input.serviceType ? { serviceType: input.serviceType } : {}),
    ...(filePath ? { filePath } : {}),
    ...(line ? { line } : {}),
    ...(column ? { column } : {}),
    ...(input.method ? { method: input.method } : {}),
    ...(input.route ? { route: input.route } : {}),
    ...(input.errorCode ? { errorCode: input.errorCode } : {}),
    ...(input.correlationId ? { correlationId: input.correlationId } : {}),
    ...(safeStack ? { stack: safeStack } : {}),
    source: input.source,
  };
}

export function appendBounded<T>(
  list: readonly T[],
  item: T,
  maxItems: number
): T[] {
  if (list.length < maxItems) {
    return [...list, item];
  }
  return [...list.slice(list.length - maxItems + 1), item];
}

/**
 * Constructs a structured, secret-safe AI repair prompt from selected full-stack
 * runtime diagnostics, ready to be passed directly into Phase 3's GenerationOrchestrator.
 */
export function buildAIRepairPrompt(
  diagnostics: readonly RuntimeDiagnostic[],
  activeFilePath: string | null
): string {
  const relevant = diagnostics.slice(0, 10);
  const lines: string[] = [
    "Fix the following runtime/build/database diagnostics reported while running this project in NOVA BUILDER's local runtime.",
    "Propose a minimal, targeted file-change plan across frontend, backend, shared types, or database migrations that resolves the root cause without breaking existing functionality.",
    "Never hardcode secrets or bypass authentication/validation checks.",
    "",
    "Runtime Diagnostics:",
  ];

  for (const [idx, diag] of relevant.entries()) {
    const loc = diag.filePath
      ? ` (${diag.filePath}${diag.line ? `:${diag.line}` : ""}${diag.column ? `:${diag.column}` : ""})`
      : "";
    const svc = diag.serviceType ? ` / ${diag.serviceType}` : "";
    const httpInfo =
      diag.method || diag.route
        ? ` [${diag.method ?? "REQ"} ${diag.route ?? ""}]`
        : "";
    const errCode = diag.errorCode ? ` code=${diag.errorCode}` : "";
    lines.push(
      `${idx + 1}. [${diag.severity.toUpperCase()} / ${diag.category}${svc}]${loc}${httpInfo}${errCode}: ${redactRuntimeText(diag.message)}`
    );
    if (diag.stack) {
      const stackExcerpt = redactRuntimeText(diag.stack)
        .split("\n")
        .slice(0, 5)
        .join("\n");
      lines.push(`   Stack: ${stackExcerpt}`);
    }
  }

  if (activeFilePath) {
    lines.push("", `Currently active file in editor: ${activeFilePath}`);
  }

  lines.push(
    "",
    "Return only the standard structured JSON generation plan so the user can review the diff before applying."
  );

  return lines.join("\n");
}
