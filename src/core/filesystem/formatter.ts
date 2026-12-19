export interface FormatResult {
  formatted: string;
  changed: boolean;
}

export class FormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FormatError";
  }
}

/**
 * Deterministic client-side code formatter:
 * - JSON: strict parse + 2-space pretty print with trailing newline
 * - Code/Text: CRLF -> LF, expand leading tabs to 2 spaces, trim trailing
 *   whitespace, collapse >2 consecutive blank lines, ensure single trailing newline.
 */
export function formatFileContent(content: string, language: string): FormatResult {
  const normalizedLang = language.toLowerCase();

  if (normalizedLang === "json") {
    const trimmed = content.trim();
    if (!trimmed) {
      return { formatted: "", changed: content !== "" };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      throw new FormatError(
        err instanceof Error
          ? `Invalid JSON: ${err.message}`
          : "Cannot format invalid JSON."
      );
    }
    const formatted = `${JSON.stringify(parsed, null, 2)}\n`;
    return { formatted, changed: formatted !== content };
  }

  const normalizedNewlines = content.replace(/\r\n?/g, "\n");
  const rawLines = normalizedNewlines.split("\n");
  const cleanedLines: string[] = [];
  let consecutiveBlank = 0;

  for (const rawLine of rawLines) {
    const expandedTabs = rawLine.replace(/^\t+/, (tabs) => "  ".repeat(tabs.length));
    const trimmedRight = expandedTabs.replace(/[ \t]+$/g, "");

    if (trimmedRight === "") {
      consecutiveBlank += 1;
      if (consecutiveBlank <= 1) {
        cleanedLines.push("");
      }
    } else {
      consecutiveBlank = 0;
      cleanedLines.push(trimmedRight);
    }
  }

  // Strip trailing blank lines, then append a single trailing newline if non-empty
  while (cleanedLines.length > 0 && cleanedLines[cleanedLines.length - 1] === "") {
    cleanedLines.pop();
  }

  const formatted = cleanedLines.length > 0 ? `${cleanedLines.join("\n")}\n` : "";
  return { formatted, changed: formatted !== content };
}
