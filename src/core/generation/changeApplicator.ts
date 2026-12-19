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
  const prevLines = existingFile ? existingFile.content.split("\n") : [];
  const nextLines =
    operation.action === "delete"
      ? []
      : (operation.content ?? "").split("\n");

  const previewLines: DiffLine[] = [];
  let linesAdded = 0;
  let linesRemoved = 0;

  if (operation.action === "create") {
    linesAdded = nextLines.length;
    for (const line of nextLines.slice(0, MAX_PREVIEW_LINES)) {
      previewLines.push({ type: "added", text: line });
    }
  } else if (operation.action === "delete") {
    linesRemoved = prevLines.length;
    for (const line of prevLines.slice(0, MAX_PREVIEW_LINES)) {
      previewLines.push({ type: "removed", text: line });
    }
  } else {
    const maxLen = Math.max(prevLines.length, nextLines.length);
    for (let i = 0; i < maxLen; i += 1) {
      const prev = prevLines[i];
      const next = nextLines[i];
      if (prev === next) {
        if (prev !== undefined && previewLines.length < MAX_PREVIEW_LINES) {
          previewLines.push({ type: "context", text: prev });
        }
      } else {
        if (prev !== undefined) {
          linesRemoved += 1;
          if (previewLines.length < MAX_PREVIEW_LINES) {
            previewLines.push({ type: "removed", text: prev });
          }
        }
        if (next !== undefined) {
          linesAdded += 1;
          if (previewLines.length < MAX_PREVIEW_LINES) {
            previewLines.push({ type: "added", text: next });
          }
        }
      }
    }
  }

  return {
    path: operation.path,
    action: operation.action,
    linesAdded,
    linesRemoved,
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
    const existing = fileMap.get(op.path);
    if (op.action === "create" && existing) {
      throw new GenerationParseError(
        `Cannot create "${op.path}": file already exists in project.`
      );
    }
    if ((op.action === "update" || op.action === "delete") && !existing) {
      throw new GenerationParseError(
        `Cannot ${op.action} "${op.path}": file does not exist in project.`
      );
    }

    snapshots.push({
      path: op.path,
      existedBefore: existing !== undefined,
      previousContent: existing ? existing.content : null,
      previousLanguage: existing ? existing.language : null,
      nextContent: op.action === "delete" ? null : (op.content ?? ""),
    });

    diffSummaries.push(computeDiffSummary(op, existing));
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
    if (op.action === "delete") {
      nextMap.delete(op.path);
    } else {
      nextMap.set(op.path, {
        path: op.path,
        content: op.content ?? "",
        language: inferLanguageFromPath(op.path),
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
