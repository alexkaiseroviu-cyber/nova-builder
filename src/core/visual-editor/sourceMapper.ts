import type {
  ProjectFileSnapshot,
  SourceMappingResult,
} from "./contracts";
import {
  computeContentHash,
  parseAndValidateSourceLocator,
} from "./sanitizers";
import { detectSourceFileKind, parseSourceElements } from "./sourceParser";

export interface ResolveSourceMappingOptions {
  locatorRaw: string | null | undefined;
  expectedTagName?: string;
  files: readonly ProjectFileSnapshot[];
  /** If provided, detects concurrent code or AI edits made since the preview/selection snapshot */
  expectedFileHash?: string | null;
}

/**
 * Resolves a data-nova-source locator ("path:line:col") against the current
 * authoritative project source files.
 */
export function resolveSourceMapping({
  locatorRaw,
  expectedTagName,
  files,
  expectedFileHash,
}: ResolveSourceMappingOptions): SourceMappingResult {
  const parsed = parseAndValidateSourceLocator(locatorRaw, expectedTagName);
  if (!parsed.valid) {
    return {
      status: "unmapped",
      locator: null,
      filePath: null,
      fileKind: "unsupported",
      fileContent: null,
      fileHash: null,
      node: null,
      reason: parsed.reason,
    };
  }

  const { locator } = parsed;
  const fileKind = detectSourceFileKind(locator.filePath);
  if (fileKind === "unsupported") {
    return {
      status: "unmapped",
      locator,
      filePath: locator.filePath,
      fileKind,
      fileContent: null,
      fileHash: null,
      node: null,
      reason: `File "${locator.filePath}" is not a supported JSX/TSX or HTML source file.`,
    };
  }

  const file = files.find((f) => f.path === locator.filePath);
  if (!file) {
    return {
      status: "stale",
      locator,
      filePath: locator.filePath,
      fileKind,
      fileContent: null,
      fileHash: null,
      node: null,
      reason: `Source file "${locator.filePath}" no longer exists in the project.`,
    };
  }

  const currentHash = computeContentHash(file.content);
  if (expectedFileHash && expectedFileHash !== currentHash) {
    return {
      status: "conflict",
      locator,
      filePath: file.path,
      fileKind,
      fileContent: file.content,
      fileHash: currentHash,
      node: null,
      reason: `"${file.path}" was modified by code or AI edits since this element was selected. Refresh or re-select before applying.`,
    };
  }

  const elements = parseSourceElements(file.content, fileKind);

  // 1. Exact line + column match
  const exact = elements.find(
    (el) => el.line === locator.line && el.column === locator.column
  );
  if (exact) {
    if (
      expectedTagName &&
      exact.tagName.toLowerCase() !== expectedTagName.toLowerCase()
    ) {
      return {
        status: "stale",
        locator,
        filePath: file.path,
        fileKind,
        fileContent: file.content,
        fileHash: currentHash,
        node: null,
        reason: `Source at ${locator.raw} is now <${exact.tagName}> instead of <${expectedTagName}>. Preview mapping is stale.`,
      };
    }

    return {
      status: "mapped",
      locator,
      filePath: file.path,
      fileKind,
      fileContent: file.content,
      fileHash: currentHash,
      node: exact,
      reason: null,
    };
  }

  // 2. Fallback: unique same-line & same-tag match (handles minor indentation edits)
  if (expectedTagName) {
    const sameLine = elements.filter(
      (el) =>
        el.line === locator.line &&
        el.tagName.toLowerCase() === expectedTagName.toLowerCase()
    );
    if (sameLine.length === 1 && sameLine[0]) {
      return {
        status: "mapped",
        locator,
        filePath: file.path,
        fileKind,
        fileContent: file.content,
        fileHash: currentHash,
        node: sameLine[0],
        reason: null,
      };
    }
  }

  return {
    status: "stale",
    locator,
    filePath: file.path,
    fileKind,
    fileContent: file.content,
    fileHash: currentHash,
    node: null,
    reason: `Could not locate element at ${locator.raw} in "${file.path}". Source may have changed since the preview rendered.`,
  };
}
