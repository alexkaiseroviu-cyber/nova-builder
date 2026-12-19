import { computeFileDiff } from "../filesystem/diff";
import { validateRelativeFilePath } from "../filesystem/pathValidation";
import {
  type Project,
  type ProjectFile,
  inferLanguageFromPath,
} from "../projects/models";
import {
  type DiffLine,
  type DiffSummary,
  type FileChangeOperation,
  type FileSnapshot,
  GenerationParseError,
} from "./models";

const MAX_PREVIEW_LINES = 60;

export function computeDiffSummary(
  operation: FileChangeOperation,
  existingFile: ProjectFile | undefined
): DiffSummary {
  const prevContent = existingFile ? existingFile.content : null;
  const nextContent =
    operation.action === "delete" ? null : (operation.content ?? "");

  const computed = computeFileDiff(prevContent, nextContent);
  const previewLines: DiffLine[] = computed.unified
    .slice(0, MAX_PREVIEW_LINES)
    .map((line) => ({ type: line.type, text: line.text }));

  return {
    path: operation.path,
    action: operation.action,
    linesAdded: computed.linesAdded,
    linesRemoved: computed.linesRemoved,
    previewLines,
    rationale: operation.rationale,
  };
}

export function buildSnapshotsAndDiffs(
  project: Project,
  operations: readonly FileChangeOperation[]
): { snapshots: FileSnapshot[]; diffSummaries: DiffSummary[] } {
  const fileMap = new Map(project.files.map((f) => [f.path, f]));
  const snapshots: FileSnapshot[] = [];
  const diffSummaries: DiffSummary[] = [];

  for (const op of operations) {
    let safePath: string;
    try {
      safePath = validateRelativeFilePath(op.path, { allowLeadingSlash: false });
    } catch (err) {
      throw new GenerationParseError(
        err instanceof Error ? err.message : `Invalid file path "${op.path}".`
      );
    }

    const existing = fileMap.get(safePath);
    if (op.action === "create" && existing) {
      throw new GenerationParseError(
        `Cannot create "${safePath}": file already exists in project.`
      );
    }
    if ((op.action === "update" || op.action === "delete") && !existing) {
      throw new GenerationParseError(
        `Cannot ${op.action} "${safePath}": file does not exist in project.`
      );
    }

    snapshots.push({
      path: safePath,
      existedBefore: existing !== undefined,
      previousContent: existing ? existing.content : null,
      previousLanguage: existing ? existing.language : null,
      nextContent: op.action === "delete" ? null : (op.content ?? ""),
    });

    diffSummaries.push(computeDiffSummary({ ...op, path: safePath }, existing));
  }

  return { snapshots, diffSummaries };
}

export function applyOperationsAtomically(
  project: Project,
  operations: readonly FileChangeOperation[]
): Project {
  buildSnapshotsAndDiffs(project, operations);

  const now = new Date().toISOString();
  const nextMap = new Map<string, ProjectFile>(
    project.files.map((f) => [f.path, { ...f }])
  );

  for (const op of operations) {
    const safePath = validateRelativeFilePath(op.path, { allowLeadingSlash: false });
    if (op.action === "delete") {
      nextMap.delete(safePath);
    } else {
      nextMap.set(safePath, {
        path: safePath,
        content: op.content ?? "",
        language: inferLanguageFromPath(safePath),
        updatedAt: now,
      });
    }
  }

  const nextFiles = Array.from(nextMap.values()).sort((a, b) =>
    a.path.localeCompare(b.path)
  );

  return {
    ...project,
    updatedAt: now,
    files: nextFiles,
  };
}

export function restoreSnapshotsAtomically(
  project: Project,
  snapshots: readonly FileSnapshot[]
): Project {
  const now = new Date().toISOString();
  const nextMap = new Map<string, ProjectFile>(
    project.files.map((f) => [f.path, { ...f }])
  );

  for (const snap of snapshots) {
    if (!snap.existedBefore) {
      nextMap.delete(snap.path);
    } else {
      nextMap.set(snap.path, {
        path: snap.path,
        content: snap.previousContent ?? "",
        language: snap.previousLanguage ?? inferLanguageFromPath(snap.path),
        updatedAt: now,
      });
    }
  }

  const nextFiles = Array.from(nextMap.values()).sort((a, b) =>
    a.path.localeCompare(b.path)
  );

  return {
    ...project,
    updatedAt: now,
    files: nextFiles,
  };
}
