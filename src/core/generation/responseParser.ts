import { validateFilePath } from "../projects/models";
import {
  type FileChangeAction,
  type FileChangeOperation,
  GenerationParseError,
  type GenerationPlan,
} from "./models";

export interface ParseOptions {
  existingPaths?: ReadonlySet<string>;
  maxOperations?: number;
  maxFileContentChars?: number;
}

const DEFAULT_MAX_OPERATIONS = 30;
const DEFAULT_MAX_FILE_CHARS = 250_000;
const VALID_ACTIONS = new Set<FileChangeAction>(["create", "update", "delete"]);
const FENCED_JSON_RE = new RegExp("\x60\x60\x60(?:json)?\\s*([\\s\\S]*?)\\s*\x60\x60\x60", "i");

function extractJsonCandidate(rawOutput: string): string {
  const trimmed = rawOutput.trim();
  if (!trimmed) {
    throw new GenerationParseError("Model returned an empty response.");
  }

  const fenced = trimmed.match(FENCED_JSON_RE);
  if (fenced?.[1]) {
    return fenced[1].trim();
  }

  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }

  return trimmed;
}

function validateStrictRelativePath(rawPath: unknown): string {
  if (typeof rawPath !== "string") {
    throw new GenerationParseError("Every file operation must include a string path.");
  }
  if (rawPath.includes("\0")) {
    throw new GenerationParseError("File path contains an illegal null byte.");
  }
  const trimmed = rawPath.trim();
  if (trimmed.startsWith("/") || trimmed.startsWith("\\") || /^[a-zA-Z]:/.test(trimmed)) {
    throw new GenerationParseError(
      `Absolute file path "${trimmed}" is not allowed. Paths must be relative to the project root.`
    );
  }
  try {
    return validateFilePath(trimmed);
  } catch (err) {
    throw new GenerationParseError(
      err instanceof Error ? err.message : `Invalid file path "${trimmed}".`
    );
  }
}

export function parseGenerationResponse(
  rawOutput: string,
  options: ParseOptions = {}
): GenerationPlan {
  const maxOperations = options.maxOperations ?? DEFAULT_MAX_OPERATIONS;
  const maxFileContentChars =
    options.maxFileContentChars ?? DEFAULT_MAX_FILE_CHARS;

  const candidate = extractJsonCandidate(rawOutput);
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    throw new GenerationParseError(
      "Could not parse model output as valid JSON. Ensure the model returns the required JSON plan."
    );
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new GenerationParseError("Generation plan must be a JSON object.");
  }

  const record = parsed as Record<string, unknown>;
  const summary =
    typeof record.summary === "string" ? record.summary.trim() : "";
  if (!summary) {
    throw new GenerationParseError(
      'Generation plan is missing a non-empty "summary" string.'
    );
  }

  const architectureNotes: string[] = [];
  if (record.architectureNotes !== undefined) {
    if (!Array.isArray(record.architectureNotes)) {
      throw new GenerationParseError('"architectureNotes" must be an array of strings.');
    }
    for (const note of record.architectureNotes) {
      if (typeof note === "string" && note.trim()) {
        architectureNotes.push(note.trim());
      }
    }
  }

  if (!Array.isArray(record.operations) || record.operations.length === 0) {
    throw new GenerationParseError(
      'Generation plan must include a non-empty "operations" array.'
    );
  }

  if (record.operations.length > maxOperations) {
    throw new GenerationParseError(
      `Generation plan contains ${record.operations.length} operations, exceeding the safety limit of ${maxOperations}.`
    );
  }

  const seenPaths = new Set<string>();
  const operations: FileChangeOperation[] = [];

  for (const rawOp of record.operations) {
    if (!rawOp || typeof rawOp !== "object" || Array.isArray(rawOp)) {
      throw new GenerationParseError("Each operation must be a JSON object.");
    }
    const opRecord = rawOp as Record<string, unknown>;
    const action = opRecord.action as FileChangeAction;
    if (!VALID_ACTIONS.has(action)) {
      throw new GenerationParseError(
        `Invalid operation action "${String(opRecord.action)}". Expected "create", "update", or "delete".`
      );
    }

    const path = validateStrictRelativePath(opRecord.path);
    if (seenPaths.has(path)) {
      throw new GenerationParseError(
        `Duplicate operation targeting "${path}" in the same generation plan.`
      );
    }
    seenPaths.add(path);

    const rationale =
      typeof opRecord.rationale === "string"
        ? opRecord.rationale.trim()
        : undefined;

    if (action === "create" || action === "update") {
      if (typeof opRecord.content !== "string") {
        throw new GenerationParseError(
          `Operation "${action}" for "${path}" requires string "content".`
        );
      }
      if (opRecord.content.length > maxFileContentChars) {
        throw new GenerationParseError(
          `File "${path}" exceeds maximum allowed content size (${maxFileContentChars} characters).`
        );
      }
    }

    if (options.existingPaths) {
      const exists = options.existingPaths.has(path);
      if (action === "create" && exists) {
        throw new GenerationParseError(
          `Cannot "create" "${path}" because it already exists. Use "update" instead.`
        );
      }
      if (action === "update" && !exists) {
        throw new GenerationParseError(
          `Cannot "update" "${path}" because it does not exist. Use "create" instead.`
        );
      }
      if (action === "delete" && !exists) {
        throw new GenerationParseError(
          `Cannot "delete" "${path}" because it does not exist in the project.`
        );
      }
    }

    operations.push({
      action,
      path,
      content: action === "delete" ? undefined : (opRecord.content as string),
      rationale,
    });
  }

  return {
    summary,
    architectureNotes,
    operations,
  };
}
