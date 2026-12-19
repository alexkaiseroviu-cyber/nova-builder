export type UnifiedDiffLineType = "context" | "added" | "removed";

export interface UnifiedDiffLine {
  type: UnifiedDiffLineType;
  oldLineNumber: number | null;
  newLineNumber: number | null;
  text: string;
}

export interface SideBySideDiffRow {
  leftLineNumber: number | null;
  leftText: string | null;
  leftType: "context" | "removed" | "empty";
  rightLineNumber: number | null;
  rightText: string | null;
  rightType: "context" | "added" | "empty";
}

export interface ComputedFileDiff {
  linesAdded: number;
  linesRemoved: number;
  unified: UnifiedDiffLine[];
  sideBySide: SideBySideDiffRow[];
}

const MAX_LCS_CELLS = 400_000;

function splitLines(content: string | null): string[] {
  if (content === null || content === "") return [];
  return content.replace(/\r\n?/g, "\n").split("\n");
}

function computeLcsDiff(
  oldLines: readonly string[],
  newLines: readonly string[]
): UnifiedDiffLine[] {
  const m = oldLines.length;
  const n = newLines.length;

  // Fallback to linear comparison for very large files to keep UI responsive
  if (m * n > MAX_LCS_CELLS) {
    const out: UnifiedDiffLine[] = [];
    const maxLen = Math.max(m, n);
    for (let i = 0; i < maxLen; i += 1) {
      const o = oldLines[i];
      const nw = newLines[i];
      if (o === nw && o !== undefined) {
        out.push({ type: "context", oldLineNumber: i + 1, newLineNumber: i + 1, text: o });
      } else {
        if (o !== undefined) {
          out.push({ type: "removed", oldLineNumber: i + 1, newLineNumber: null, text: o });
        }
        if (nw !== undefined) {
          out.push({ type: "added", oldLineNumber: null, newLineNumber: i + 1, text: nw });
        }
      }
    }
    return out;
  }

  // Flat 1D Uint32Array for zero-allocation indexing & strict TS safety
  const stride = n + 1;
  const dp = new Uint32Array((m + 1) * stride);

  for (let i = m - 1; i >= 0; i -= 1) {
    const oldLine = oldLines[i] ?? "";
    const rowOffset = i * stride;
    const nextRowOffset = (i + 1) * stride;
    for (let j = n - 1; j >= 0; j -= 1) {
      const newLine = newLines[j] ?? "";
      if (oldLine === newLine) {
        dp[rowOffset + j] = (dp[nextRowOffset + j + 1] ?? 0) + 1;
      } else {
        const down = dp[nextRowOffset + j] ?? 0;
        const right = dp[rowOffset + j + 1] ?? 0;
        dp[rowOffset + j] = down >= right ? down : right;
      }
    }
  }

  const result: UnifiedDiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    const oldLine = oldLines[i] ?? "";
    const newLine = newLines[j] ?? "";
    if (oldLine === newLine) {
      result.push({
        type: "context",
        oldLineNumber: i + 1,
        newLineNumber: j + 1,
        text: oldLine,
      });
      i += 1;
      j += 1;
    } else if ((dp[(i + 1) * stride + j] ?? 0) >= (dp[i * stride + j + 1] ?? 0)) {
      result.push({
        type: "removed",
        oldLineNumber: i + 1,
        newLineNumber: null,
        text: oldLine,
      });
      i += 1;
    } else {
      result.push({
        type: "added",
        oldLineNumber: null,
        newLineNumber: j + 1,
        text: newLine,
      });
      j += 1;
    }
  }

  while (i < m) {
    result.push({
      type: "removed",
      oldLineNumber: i + 1,
      newLineNumber: null,
      text: oldLines[i] ?? "",
    });
    i += 1;
  }
  while (j < n) {
    result.push({
      type: "added",
      oldLineNumber: null,
      newLineNumber: j + 1,
      text: newLines[j] ?? "",
    });
    j += 1;
  }

  return result;
}

function buildSideBySide(unified: readonly UnifiedDiffLine[]): SideBySideDiffRow[] {
  const rows: SideBySideDiffRow[] = [];
  let idx = 0;

  while (idx < unified.length) {
    const line = unified[idx];
    if (!line) break;
    if (line.type === "context") {
      rows.push({
        leftLineNumber: line.oldLineNumber,
        leftText: line.text,
        leftType: "context",
        rightLineNumber: line.newLineNumber,
        rightText: line.text,
        rightType: "context",
      });
      idx += 1;
      continue;
    }

    const removedBatch: UnifiedDiffLine[] = [];
    const addedBatch: UnifiedDiffLine[] = [];

    while (idx < unified.length) {
      const cur = unified[idx];
      if (!cur || cur.type !== "removed") break;
      removedBatch.push(cur);
      idx += 1;
    }
    while (idx < unified.length) {
      const cur = unified[idx];
      if (!cur || cur.type !== "added") break;
      addedBatch.push(cur);
      idx += 1;
    }

    const pairCount = Math.max(removedBatch.length, addedBatch.length);
    for (let k = 0; k < pairCount; k += 1) {
      const rem = removedBatch[k];
      const add = addedBatch[k];
      rows.push({
        leftLineNumber: rem ? rem.oldLineNumber : null,
        leftText: rem ? rem.text : null,
        leftType: rem ? "removed" : "empty",
        rightLineNumber: add ? add.newLineNumber : null,
        rightText: add ? add.text : null,
        rightType: add ? "added" : "empty",
      });
    }
  }

  return rows;
}

export function computeFileDiff(
  oldContent: string | null,
  newContent: string | null
): ComputedFileDiff {
  const oldLines = splitLines(oldContent);
  const newLines = splitLines(newContent);
  const unified = computeLcsDiff(oldLines, newLines);

  let linesAdded = 0;
  let linesRemoved = 0;
  for (const line of unified) {
    if (line.type === "added") linesAdded += 1;
    else if (line.type === "removed") linesRemoved += 1;
  }

  return {
    linesAdded,
    linesRemoved,
    unified,
    sideBySide: buildSideBySide(unified),
  };
}
