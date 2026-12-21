import { detectSourceFileKind, parseSourceElements } from "./sourceParser.js";

const NON_INSTRUMENTED_TAGS = new Set([
  "html",
  "head",
  "title",
  "meta",
  "link",
  "script",
  "style",
  "noscript",
  "base",
  "template",
]);

function isIntrinsicTag(tagName: string, fileKind: "jsx" | "html"): boolean {
  if (!tagName) return false;
  if (fileKind === "html") {
    return !NON_INSTRUMENTED_TAGS.has(tagName.toLowerCase());
  }
  // In JSX/TSX, intrinsic DOM elements start with a lowercase letter (e.g. div, button, h1).
  // Capitalized components (e.g. <Card />) may not forward unknown data-* attributes.
  const first = tagName[0] ?? "";
  if (first < "a" || first > "z") return false;
  return !NON_INSTRUMENTED_TAGS.has(tagName.toLowerCase());
}

/**
 * Instruments JSX/TSX or HTML source code with data-nova-source="filePath:line:col"
 * and data-nova-tag="tagName" attributes strictly for live dev preview.
 *
 * Never mutates user source files and must NEVER be called by production builds
 * or portable ZIP exports.
 */
export function instrumentSourceForPreview(
  relativeFilePath: string,
  content: string
): string {
  const fileKind = detectSourceFileKind(relativeFilePath);
  if (fileKind === "unsupported") {
    return content;
  }

  const normalizedPath = relativeFilePath.replace(/\\/g, "/").replace(/^\/+/, "");
  const nodes = parseSourceElements(content, fileKind);
  if (nodes.length === 0) return content;

  const insertions: Array<{ offset: number; text: string }> = [];

  for (const node of nodes) {
    if (!isIntrinsicTag(node.tagName, fileKind)) continue;
    const alreadyTagged = node.attributes.some(
      (a) => a.name === "data-nova-source"
    );
    if (alreadyTagged) continue;

    // Insert right before '>' or '/>' of the opening tag
    const insertOffset = node.selfClosing && content.slice(node.openEnd - 2, node.openEnd) === "/>"
      ? node.openEnd - 2
      : node.openEnd - 1;

    if (insertOffset < node.openStart || insertOffset >= content.length) continue;

    const locator = `${normalizedPath}:${node.line}:${node.column}`;
    const safeLocator = locator.replace(/"/g, "&quot;");
    const safeTag = node.tagName.replace(/"/g, "&quot;");
    insertions.push({
      offset: insertOffset,
      text: ` data-nova-source="${safeLocator}" data-nova-tag="${safeTag}"`,
    });
  }

  if (insertions.length === 0) return content;

  // Apply in reverse offset order so earlier offsets stay exact
  insertions.sort((a, b) => b.offset - a.offset);
  let out = content;
  for (const ins of insertions) {
    out = out.slice(0, ins.offset) + ins.text + out.slice(ins.offset);
  }
  return out;
}
