import type {
  ProjectFileSnapshot,
  VisualEditTransaction,
} from "./contracts";
import { computeContentHash } from "./sanitizers";

const MAX_HISTORY_ENTRIES = 60;
const DEFAULT_GROUP_WINDOW_MS = 1_500;

export interface VisualHistoryState {
  undoStack: VisualEditTransaction[];
  redoStack: VisualEditTransaction[];
  dirty: boolean;
}

export type HistoryApplyPlan =
  | {
      ok: true;
      filePath: string;
      nextContent: string;
      transaction: VisualEditTransaction;
      nextState: VisualHistoryState;
    }
  | {
      ok: false;
      conflict: boolean;
      reason: string;
    };

export function createInitialVisualHistoryState(): VisualHistoryState {
  return {
    undoStack: [],
    redoStack: [],
    dirty: false,
  };
}

/**
 * Records a completed visual edit transaction, optionally merging rapid
 * consecutive edits with the same groupKey (e.g., typing text or adjusting
 * the same property) into a single logical undo step.
 */
export function recordVisualTransaction(
  state: VisualHistoryState,
  tx: VisualEditTransaction,
  groupWindowMs = DEFAULT_GROUP_WINDOW_MS
): VisualHistoryState {
  const undoStack = [...state.undoStack];
  const last = undoStack[undoStack.length - 1];

  const canMerge =
    last !== undefined &&
    last.filePath === tx.filePath &&
    last.groupKey === tx.groupKey &&
    last.afterHash === tx.beforeHash &&
    Date.parse(tx.timestamp) - Date.parse(last.timestamp) <= groupWindowMs;

  if (canMerge && last) {
    undoStack[undoStack.length - 1] = {
      ...last,
      timestamp: tx.timestamp,
      summary: tx.summary,
      afterContent: tx.afterContent,
      afterHash: tx.afterHash,
      operations: [...last.operations, ...tx.operations],
    };
  } else {
    undoStack.push(tx);
    if (undoStack.length > MAX_HISTORY_ENTRIES) {
      undoStack.splice(0, undoStack.length - MAX_HISTORY_ENTRIES);
    }
  }

  return {
    undoStack,
    redoStack: [],
    dirty: true,
  };
}

/**
 * Plans an undo operation, verifying that the target file still matches the
 * transaction's afterHash so undo never silently clobbers newer code or AI edits.
 */
export function planVisualUndo(
  state: VisualHistoryState,
  currentFiles: readonly ProjectFileSnapshot[]
): HistoryApplyPlan {
  if (state.undoStack.length === 0) {
    return {
      ok: false,
      conflict: false,
      reason: "Nothing to undo.",
    };
  }

  const tx = state.undoStack[state.undoStack.length - 1];
  if (!tx) {
    return { ok: false, conflict: false, reason: "Nothing to undo." };
  }

  const currentFile = currentFiles.find((f) => f.path === tx.filePath);
  if (!currentFile) {
    return {
      ok: false,
      conflict: true,
      reason: `Cannot undo: "${tx.filePath}" no longer exists.`,
    };
  }

  const currentHash = computeContentHash(currentFile.content);
  if (currentHash !== tx.afterHash) {
    return {
      ok: false,
      conflict: true,
      reason: `Undo blocked: "${tx.filePath}" was modified by code or AI edits after this visual change.`,
    };
  }

  const nextUndo = state.undoStack.slice(0, -1);
  const nextRedo = [...state.redoStack, tx];

  return {
    ok: true,
    filePath: tx.filePath,
    nextContent: tx.beforeContent,
    transaction: tx,
    nextState: {
      undoStack: nextUndo,
      redoStack: nextRedo,
      dirty: nextUndo.length > 0,
    },
  };
}

/**
 * Plans a redo operation, verifying that the target file still matches beforeHash.
 */
export function planVisualRedo(
  state: VisualHistoryState,
  currentFiles: readonly ProjectFileSnapshot[]
): HistoryApplyPlan {
  if (state.redoStack.length === 0) {
    return {
      ok: false,
      conflict: false,
      reason: "Nothing to redo.",
    };
  }

  const tx = state.redoStack[state.redoStack.length - 1];
  if (!tx) {
    return { ok: false, conflict: false, reason: "Nothing to redo." };
  }

  const currentFile = currentFiles.find((f) => f.path === tx.filePath);
  if (!currentFile) {
    return {
      ok: false,
      conflict: true,
      reason: `Cannot redo: "${tx.filePath}" no longer exists.`,
    };
  }

  const currentHash = computeContentHash(currentFile.content);
  if (currentHash !== tx.beforeHash) {
    return {
      ok: false,
      conflict: true,
      reason: `Redo blocked: "${tx.filePath}" was modified after undo.`,
    };
  }

  const nextRedo = state.redoStack.slice(0, -1);
  const nextUndo = [...state.undoStack, tx];

  return {
    ok: true,
    filePath: tx.filePath,
    nextContent: tx.afterContent,
    transaction: tx,
    nextState: {
      undoStack: nextUndo,
      redoStack: nextRedo,
      dirty: true,
    },
  };
}

/**
 * Reverts a specific visual transaction by ID if it is the latest change to its file
 * and no conflicting manual/AI edits occurred.
 */
export function planRevertVisualTransaction(
  state: VisualHistoryState,
  transactionId: string,
  currentFiles: readonly ProjectFileSnapshot[]
): HistoryApplyPlan {
  const idx = state.undoStack.findIndex((t) => t.id === transactionId);
  if (idx === -1) {
    return {
      ok: false,
      conflict: false,
      reason: "Visual change not found in history.",
    };
  }

  const tx = state.undoStack[idx];
  if (!tx) {
    return { ok: false, conflict: false, reason: "Visual change not found." };
  }

  const currentFile = currentFiles.find((f) => f.path === tx.filePath);
  if (!currentFile) {
    return {
      ok: false,
      conflict: true,
      reason: `Cannot revert: "${tx.filePath}" no longer exists.`,
    };
  }

  const currentHash = computeContentHash(currentFile.content);
  if (currentHash !== tx.afterHash) {
    return {
      ok: false,
      conflict: true,
      reason: `Cannot safely revert "${tx.summary}" because "${tx.filePath}" has newer edits.`,
    };
  }

  const nextUndo = state.undoStack.filter((t) => t.id !== transactionId);
  return {
    ok: true,
    filePath: tx.filePath,
    nextContent: tx.beforeContent,
    transaction: tx,
    nextState: {
      undoStack: nextUndo,
      redoStack: [...state.redoStack, tx],
      dirty: nextUndo.length > 0,
    },
  };
}
