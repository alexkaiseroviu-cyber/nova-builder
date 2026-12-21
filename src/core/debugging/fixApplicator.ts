import { computeFileDiff } from "../filesystem/diff.js";
import { validateRelativeFilePath } from "../filesystem/pathValidation.js";
import { inferLanguageFromPath, type ProjectFile } from "../projects/models.js";
import type {
  AppliedFixRecord,
  FixApplyConflict,
  FixFileSnapshot,
  ProposedFilePatch,
} from "./contracts.js";
import { isForbiddenDebugTargetPath } from "./redaction.js";

export interface PatchValidationLimits {
  maxPatchFiles?: number;
  maxPatchLines?: number;
}

export interface PatchValidationResult {
  valid: boolean;
  errors: string[];
  totalFiles: number;
  totalChangedLines: number;
  fileSummaries: Array<{
    path: string;
    action: ProposedFilePatch["action"];
    linesAdded: number;
    linesRemoved: number;
    rationale: string;
  }>;
}

export function hashFileContent(content: string | null): string {
  if (content === null) return "null";
  let h1 = 0xdeadbeef ^ content.length;
  let h2 = 0x41c6ce57 ^ content.length;
  for (let i = 0; i < content.length; i += 1) {
    const ch = content.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

export function captureBaselineHashes(
  files: readonly { path: string; content: string }[]
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const f of files) {
    map[f.path] = hashFileContent(f.content);
  }
  return map;
}

export function validateFixPatch(
  files: readonly { path: string; content: string }[],
  patches: readonly ProposedFilePatch[],
  limits: PatchValidationLimits = {}
): PatchValidationResult {
  const errors: string[] = [];
  const fileMap = new Map(files.map((f) => [f.path, f]));
  const seen = new Set<string>();
  const fileSummaries: PatchValidationResult["fileSummaries"] = [];
  let totalChangedLines = 0;

  if (patches.length === 0) {
    errors.push("No file patches were proposed.");
  }

  if (limits.maxPatchFiles !== undefined && patches.length > limits.maxPatchFiles) {
    errors.push(
      `Patch touches ${patches.length} files, exceeding safety limit of ${limits.maxPatchFiles}.`
    );
  }

  for (const patch of patches) {
    let safePath: string;
    try {
      safePath = validateRelativeFilePath(patch.path, { allowLeadingSlash: false });
    } catch (err) {
      errors.push(
        `Invalid file path "${patch.path}": ${err instanceof Error ? err.message : "unsafe path"}`
      );
      continue;
    }

    if (isForbiddenDebugTargetPath(safePath)) {
      errors.push(`Patch targets forbidden path "${safePath}".`);
      continue;
    }

    if (seen.has(safePath)) {
      errors.push(`Duplicate patch for "${safePath}".`);
      continue;
    }
    seen.add(safePath);

    const existing = fileMap.get(safePath);
    if (patch.action === "create" && existing) {
      errors.push(`Cannot create "${safePath}": file already exists.`);
      continue;
    }
    if ((patch.action === "update" || patch.action === "delete") && !existing) {
      errors.push(`Cannot ${patch.action} "${safePath}": file does not exist.`);
      continue;
    }

    const oldContent = existing ? existing.content : null;
    const newContent = patch.action === "delete" ? null : (patch.content ?? "");
    const diff = computeFileDiff(oldContent, newContent);
    totalChangedLines += diff.linesAdded + diff.linesRemoved;

    fileSummaries.push({
      path: safePath,
      action: patch.action,
      linesAdded: diff.linesAdded,
      linesRemoved: diff.linesRemoved,
      rationale: patch.rationale,
    });
  }

  if (limits.maxPatchLines !== undefined && totalChangedLines > limits.maxPatchLines) {
    errors.push(
      `Patch changes ${totalChangedLines} lines, exceeding safety limit of ${limits.maxPatchLines}.`
    );
  }

  return {
    valid: errors.length === 0,
    errors,
    totalFiles: patches.length,
    totalChangedLines,
    fileSummaries,
  };
}

/**
 * Detects whether any target file has been modified by the user since baselineHashes
 * were captured (prevents silently overwriting newer user edits).
 */
export function detectFixConflicts(
  currentFiles: readonly { path: string; content: string }[],
  patches: readonly ProposedFilePatch[],
  baselineHashes: Readonly<Record<string, string>>
): FixApplyConflict[] {
  const currentMap = new Map(currentFiles.map((f) => [f.path, f.content]));
  const conflicts: FixApplyConflict[] = [];

  for (const patch of patches) {
    const expectedHash = baselineHashes[patch.path] ?? "null";
    const currentContent = currentMap.get(patch.path) ?? null;
    const currentHash = hashFileContent(currentContent);

    if (expectedHash !== currentHash) {
      conflicts.push({
        path: patch.path,
        reason:
          currentContent === null
            ? "File was deleted after diagnosis was generated."
            : expectedHash === "null"
              ? "File was created after diagnosis was generated."
              : "File was modified after diagnosis was generated.",
        expectedHash,
        currentHash,
      });
    }
  }

  return conflicts;
}

export interface AtomicApplyFixResult {
  ok: boolean;
  files: ProjectFile[];
  record?: AppliedFixRecord;
  conflicts: FixApplyConflict[];
  errors: string[];
}

/**
 * Atomically validates, checks conflicts, captures pre-change snapshots,
 * and applies proposed fixes to ProjectFile[]. Never partially mutates.
 */
export function applyFixAtomically(input: {
  currentFiles: readonly ProjectFile[];
  diagnosisId: string;
  summary: string;
  patches: readonly ProposedFilePatch[];
  baselineHashes?: Readonly<Record<string, string>>;
  limits?: PatchValidationLimits;
  forceIgnoreConflicts?: boolean;
}): AtomicApplyFixResult {
  const validation = validateFixPatch(input.currentFiles, input.patches, input.limits);
  if (!validation.valid) {
    return {
      ok: false,
      files: [...input.currentFiles],
      conflicts: [],
      errors: validation.errors,
    };
  }

  if (input.baselineHashes && !input.forceIgnoreConflicts) {
    const conflicts = detectFixConflicts(
      input.currentFiles,
      input.patches,
      input.baselineHashes
    );
    if (conflicts.length > 0) {
      return {
        ok: false,
        files: [...input.currentFiles],
        conflicts,
        errors: conflicts.map((c) => `Conflict on ${c.path}: ${c.reason}`),
      };
    }
  }

  const now = new Date().toISOString();
  const nextMap = new Map<string, ProjectFile>(
    input.currentFiles.map((f) => [f.path, { ...f }])
  );
  const snapshots: FixFileSnapshot[] = [];

  for (const patch of input.patches) {
    const existing = nextMap.get(patch.path);
    snapshots.push({
      path: patch.path,
      existed: Boolean(existing),
      content: existing ? existing.content : null,
      contentHash: hashFileContent(existing ? existing.content : null),
    });

    if (patch.action === "delete") {
      nextMap.delete(patch.path);
    } else if (patch.action === "create") {
      nextMap.set(patch.path, {
        path: patch.path,
        content: patch.content ?? "",
        language: inferLanguageFromPath(patch.path),
        updatedAt: now,
      });
    } else if (patch.action === "update" && existing) {
      nextMap.set(patch.path, {
        ...existing,
        content: patch.content ?? "",
        updatedAt: now,
      });
    }
  }

  const nextFiles = Array.from(nextMap.values()).sort((a, b) =>
    a.path.localeCompare(b.path)
  );

  const record: AppliedFixRecord = {
    id: `fix_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    diagnosisId: input.diagnosisId,
    appliedAt: now,
    summary: input.summary,
    affectedPaths: input.patches.map((p) => p.path),
    snapshots,
    reverted: false,
    verificationStatus: "unverified",
  };

  return {
    ok: true,
    files: nextFiles,
    record,
    conflicts: [],
    errors: [],
  };
}

/**
 * Reverts an applied fix atomically using its pre-change snapshots.
 */
export function revertFixAtomically(
  currentFiles: readonly ProjectFile[],
  record: AppliedFixRecord
): { files: ProjectFile[]; record: AppliedFixRecord } {
  const now = new Date().toISOString();
  const nextMap = new Map<string, ProjectFile>(
    currentFiles.map((f) => [f.path, { ...f }])
  );

  for (const snap of record.snapshots) {
    if (!snap.existed) {
      nextMap.delete(snap.path);
    } else {
      const existing = nextMap.get(snap.path);
      nextMap.set(snap.path, {
        path: snap.path,
        content: snap.content ?? "",
        language: existing?.language ?? inferLanguageFromPath(snap.path),
        updatedAt: now,
      });
    }
  }

  return {
    files: Array.from(nextMap.values()).sort((a, b) => a.path.localeCompare(b.path)),
    record: {
      ...record,
      reverted: true,
      revertedAt: now,
    },
  };
}
