import { computeFileDiff } from "../filesystem/diff";
import type { PreviewViewport } from "../runtime/contracts";
import type {
  ParsedAttribute,
  ParsedElementNode,
  ProjectFileSnapshot,
  VisualEditOperation,
  VisualEditPlanResult,
} from "./contracts";
import {
  computeContentHash,
  sanitizeClassName,
  sanitizeCssValue,
  sanitizeTextForSource,
  toCamelCaseCssProperty,
  toKebabCaseCssProperty,
  validateCssProperty,
  validateInsertTag,
} from "./sanitizers";
import { resolveSourceMapping } from "./sourceMapper";

export interface PlanVisualEditInput {
  locatorRaw: string | null | undefined;
  expectedTagName?: string;
  operation: VisualEditOperation;
  files: readonly ProjectFileSnapshot[];
  expectedFileHash?: string | null;
  viewport?: PreviewViewport;
}

function findAttribute(
  node: ParsedElementNode,
  name: string
): ParsedAttribute | undefined {
  if (node.fileKind === "html") {
    const lower = name.toLowerCase();
    return node.attributes.find((a) => a.name.toLowerCase() === lower);
  }
  return node.attributes.find((a) => a.name === name);
}

function getLineIndentation(content: string, offset: number): string {
  const lineStart = content.lastIndexOf("\n", Math.max(0, offset - 1)) + 1;
  let indent = "";
  for (let i = lineStart; i < offset; i += 1) {
    const ch = content[i];
    if (ch === " " || ch === "\t") {
      indent += ch;
    } else {
      break;
    }
  }
  return indent;
}

function getOpeningTagInsertPoint(content: string, node: ParsedElementNode): number {
  if (node.selfClosing && content.slice(node.openEnd - 2, node.openEnd) === "/>") {
    return node.openEnd - 2;
  }
  return node.openEnd - 1;
}

function parseJsxStyleObject(rawValue: string): Record<string, string> | null {
  const trimmed = rawValue.trim();
  if (!trimmed.startsWith("{{") || !trimmed.endsWith("}}")) {
    return null;
  }
  const inner = trimmed.slice(2, -2).trim();
  const result: Record<string, string> = {};
  if (!inner) return result;

  // Parse simple flat key: "value" / key: 'value' / key: 123 entries safely
  const entries = inner.split(",");
  for (const rawEntry of entries) {
    const entry = rawEntry.trim();
    if (!entry) continue;
    const colonIdx = entry.indexOf(":");
    if (colonIdx === -1) return null;
    const rawKey = entry.slice(0, colonIdx).trim().replace(/^["']|["']$/g, "");
    const rawVal = entry.slice(colonIdx + 1).trim();
    if (!rawKey || !rawVal) return null;
    // Reject spreads or dynamic expressions we can't safely rewrite
    if (rawKey.startsWith("...")) return null;
    if (
      (rawVal.startsWith('"') && rawVal.endsWith('"')) ||
      (rawVal.startsWith("'") && rawVal.endsWith("'"))
    ) {
      result[toCamelCaseCssProperty(rawKey)] = rawVal.slice(1, -1);
    } else if (/^-?\d+(?:\.\d+)?$/.test(rawVal)) {
      result[toCamelCaseCssProperty(rawKey)] = rawVal;
    } else {
      return null;
    }
  }
  return result;
}

function serializeJsxStyleObject(styles: Record<string, string>): string {
  const entries = Object.entries(styles).filter(([, v]) => v.trim() !== "");
  if (entries.length === 0) return "";
  const pairs = entries.map(([k, v]) => `${toCamelCaseCssProperty(k)}: ${JSON.stringify(v)}`);
  return `style={{ ${pairs.join(", ")} }}`;
}

function parseHtmlStyleString(rawValue: string): Record<string, string> {
  const unquoted =
    (rawValue.startsWith('"') && rawValue.endsWith('"')) ||
    (rawValue.startsWith("'") && rawValue.endsWith("'"))
      ? rawValue.slice(1, -1)
      : rawValue;

  const result: Record<string, string> = {};
  for (const part of unquoted.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx === -1) continue;
    const key = toKebabCaseCssProperty(trimmed.slice(0, colonIdx));
    const val = trimmed.slice(colonIdx + 1).trim();
    if (key && val) {
      result[key] = val;
    }
  }
  return result;
}

function serializeHtmlStyleAttr(styles: Record<string, string>): string {
  const entries = Object.entries(styles).filter(([, v]) => v.trim() !== "");
  if (entries.length === 0) return "";
  const decls = entries.map(([k, v]) => `${toKebabCaseCssProperty(k)}: ${v}`);
  return `style="${decls.join("; ")}"`;
}

function applyStylesToNode(
  content: string,
  node: ParsedElementNode,
  updates: Record<string, string>
): { ok: true; updatedContent: string } | { ok: false; reason: string } {
  // Validate & sanitize every property/value first
  const validatedEntries: Array<{ kebab: string; camel: string; value: string }> = [];
  for (const [rawProp, rawVal] of Object.entries(updates)) {
    const propCheck = validateCssProperty(rawProp);
    if (!propCheck.valid) {
      return { ok: false, reason: propCheck.reason ?? "Disallowed CSS property." };
    }
    const valCheck = sanitizeCssValue(rawProp, rawVal);
    if (!valCheck.valid) {
      return { ok: false, reason: valCheck.reason ?? "Unsafe CSS value." };
    }
    validatedEntries.push({
      kebab: propCheck.kebab,
      camel: propCheck.camel,
      value: valCheck.value,
    });
  }

  const existingAttr = findAttribute(node, "style");

  if (node.fileKind === "jsx") {
    let currentStyles: Record<string, string> = {};
    if (existingAttr) {
      if (existingAttr.kind !== "expression" || !existingAttr.rawValue) {
        return {
          ok: false,
          reason: "Existing JSX style attribute is not a static object literal and cannot be safely edited visually.",
        };
      }
      const parsed = parseJsxStyleObject(existingAttr.rawValue);
      if (!parsed) {
        return {
          ok: false,
          reason: "Existing JSX style attribute uses dynamic expressions and cannot be safely overwritten.",
        };
      }
      currentStyles = parsed;
    }

    for (const entry of validatedEntries) {
      if (entry.value === "") {
        delete currentStyles[entry.camel];
      } else {
        currentStyles[entry.camel] = entry.value;
      }
    }

    const serialized = serializeJsxStyleObject(currentStyles);
    if (existingAttr) {
      if (!serialized) {
        // Remove the style attribute cleanly (and a leading space if present)
        const start =
          content[existingAttr.start - 1] === " "
            ? existingAttr.start - 1
            : existingAttr.start;
        return {
          ok: true,
          updatedContent: content.slice(0, start) + content.slice(existingAttr.end),
        };
      }
      return {
        ok: true,
        updatedContent:
          content.slice(0, existingAttr.start) +
          serialized +
          content.slice(existingAttr.end),
      };
    }

    if (!serialized) {
      return { ok: true, updatedContent: content };
    }

    const insertAt = getOpeningTagInsertPoint(content, node);
    return {
      ok: true,
      updatedContent:
        content.slice(0, insertAt) + " " + serialized + content.slice(insertAt),
    };
  }

  // HTML style="..."
  const currentStyles =
    existingAttr?.rawValue ? parseHtmlStyleString(existingAttr.rawValue) : {};

  for (const entry of validatedEntries) {
    if (entry.value === "") {
      delete currentStyles[entry.kebab];
    } else {
      currentStyles[entry.kebab] = entry.value;
    }
  }

  const serialized = serializeHtmlStyleAttr(currentStyles);
  if (existingAttr) {
    if (!serialized) {
      const start =
        content[existingAttr.start - 1] === " "
          ? existingAttr.start - 1
          : existingAttr.start;
      return {
        ok: true,
        updatedContent: content.slice(0, start) + content.slice(existingAttr.end),
      };
    }
    return {
      ok: true,
      updatedContent:
        content.slice(0, existingAttr.start) +
        serialized +
        content.slice(existingAttr.end),
    };
  }

  if (!serialized) {
    return { ok: true, updatedContent: content };
  }

  const insertAt = getOpeningTagInsertPoint(content, node);
  return {
    ok: true,
    updatedContent:
      content.slice(0, insertAt) + " " + serialized + content.slice(insertAt),
  };
}

function applyClassNameToNode(
  content: string,
  node: ParsedElementNode,
  rawClassName: string,
  viewport?: PreviewViewport
): { ok: true; updatedContent: string } | { ok: false; reason: string } {
  const isViewportScoped = rawClassName.trim().startsWith("@viewport:");
  const payloadToSanitize = isViewportScoped
    ? rawClassName.trim().slice("@viewport:".length)
    : rawClassName;

  const sanitized = sanitizeClassName(payloadToSanitize);
  if (!sanitized.valid) {
    return { ok: false, reason: sanitized.reason ?? "Invalid class name." };
  }

  const attrName = node.fileKind === "jsx" ? "className" : "class";
  const existingAttr = findAttribute(node, attrName);

  if (existingAttr && existingAttr.kind !== "string") {
    return {
      ok: false,
      reason: `Existing ${attrName} attribute is a dynamic expression and cannot be safely edited visually.`,
    };
  }

  let nextClassValue = sanitized.className;

  if (isViewportScoped && viewport === "tablet") {
    const rawTokens = sanitized.className.split(/\s+/).filter(Boolean);
    const existingRaw = existingAttr?.rawValue
      ? existingAttr.rawValue.slice(1, -1)
      : "";
    const existingTokens = existingRaw.split(/\s+/).filter(Boolean);
    const prefixed = rawTokens.map((t) => (t.startsWith("md:") ? t : `md:${t}`));
    const merged = Array.from(new Set([...existingTokens, ...prefixed])).join(" ");
    const rechecked = sanitizeClassName(merged);
    if (!rechecked.valid) {
      return { ok: false, reason: rechecked.reason ?? "Invalid responsive class." };
    }
    nextClassValue = rechecked.className;
  } else if (isViewportScoped && viewport === "mobile") {
    const rawTokens = sanitized.className.split(/\s+/).filter(Boolean);
    const existingRaw = existingAttr?.rawValue
      ? existingAttr.rawValue.slice(1, -1)
      : "";
    const existingTokens = existingRaw.split(/\s+/).filter(Boolean);
    const merged = Array.from(new Set([...existingTokens, ...rawTokens])).join(" ");
    const rechecked = sanitizeClassName(merged);
    if (!rechecked.valid) {
      return { ok: false, reason: rechecked.reason ?? "Invalid responsive class." };
    }
    nextClassValue = rechecked.className;
  }

  const serialized = nextClassValue ? `${attrName}="${nextClassValue}"` : "";

  if (existingAttr) {
    if (!serialized) {
      const start =
        content[existingAttr.start - 1] === " "
          ? existingAttr.start - 1
          : existingAttr.start;
      return {
        ok: true,
        updatedContent: content.slice(0, start) + content.slice(existingAttr.end),
      };
    }
    return {
      ok: true,
      updatedContent:
        content.slice(0, existingAttr.start) +
        serialized +
        content.slice(existingAttr.end),
    };
  }

  if (!serialized) {
    return { ok: true, updatedContent: content };
  }

  const insertAt = getOpeningTagInsertPoint(content, node);
  return {
    ok: true,
    updatedContent:
      content.slice(0, insertAt) + " " + serialized + content.slice(insertAt),
  };
}

function buildInsertedElementMarkup(
  fileKind: "jsx" | "html",
  tagName: string,
  text: string | undefined,
  className: string | undefined,
  styles: Record<string, string> | undefined
): { ok: true; markup: string } | { ok: false; reason: string } {
  const tagCheck = validateInsertTag(tagName);
  if (!tagCheck.valid || !tagCheck.tagName) {
    return { ok: false, reason: tagCheck.reason ?? "Disallowed tag." };
  }

  const attrs: string[] = [];

  if (className && className.trim()) {
    const classCheck = sanitizeClassName(className);
    if (!classCheck.valid) {
      return { ok: false, reason: classCheck.reason ?? "Invalid class name." };
    }
    if (classCheck.className) {
      attrs.push(`${fileKind === "jsx" ? "className" : "class"}="${classCheck.className}"`);
    }
  }

  if (styles && Object.keys(styles).length > 0) {
    const sanitizedStyles: Record<string, string> = {};
    for (const [k, v] of Object.entries(styles)) {
      const valCheck = sanitizeCssValue(k, v);
      if (!valCheck.valid) {
        return { ok: false, reason: valCheck.reason ?? "Invalid CSS value." };
      }
      if (valCheck.value) {
        sanitizedStyles[k] = valCheck.value;
      }
    }
    const serializedStyle =
      fileKind === "jsx"
        ? serializeJsxStyleObject(sanitizedStyles)
        : serializeHtmlStyleAttr(sanitizedStyles);
    if (serializedStyle) {
      attrs.push(serializedStyle);
    }
  }

  if (tagCheck.tagName === "img") {
    attrs.push('src=""');
    attrs.push('alt="New image"');
    const attrStr = attrs.length > 0 ? " " + attrs.join(" ") : "";
    return {
      ok: true,
      markup: fileKind === "jsx" ? `<img${attrStr} />` : `<img${attrStr}>`,
    };
  }

  if (tagCheck.tagName === "a") {
    attrs.push('href="#"');
  }

  const defaultText =
    text !== undefined
      ? text
      : tagCheck.tagName === "button"
        ? "New Button"
        : tagCheck.tagName === "a"
          ? "New Link"
          : tagCheck.tagName === "h1" ||
              tagCheck.tagName === "h2" ||
              tagCheck.tagName === "h3"
            ? "New Heading"
            : tagCheck.tagName === "p" ||
                tagCheck.tagName === "span" ||
                tagCheck.tagName === "li"
              ? "New text"
              : "New section";

  const textCheck = sanitizeTextForSource(defaultText, fileKind);
  if (!textCheck.valid) {
    return { ok: false, reason: textCheck.reason ?? "Invalid text." };
  }

  const attrStr = attrs.length > 0 ? " " + attrs.join(" ") : "";
  return {
    ok: true,
    markup: `<${tagCheck.tagName}${attrStr}>${textCheck.text}</${tagCheck.tagName}>`,
  };
}

/**
 * Generates a validated, reviewable visual-to-source edit plan with a line-level diff.
 * Does NOT mutate files directly; the caller applies the plan atomically through
 * NOVA BUILDER's existing ProjectService / filesystem layer.
 */
export function planVisualEdit(input: PlanVisualEditInput): VisualEditPlanResult {
  const mapping = resolveSourceMapping({
    locatorRaw: input.locatorRaw,
    expectedTagName: input.expectedTagName,
    files: input.files,
    expectedFileHash: input.expectedFileHash,
  });

  if (
    mapping.status !== "mapped" ||
    !mapping.node ||
    !mapping.filePath ||
    mapping.fileContent === null ||
    !mapping.fileHash ||
    !mapping.locator
  ) {
    return {
      ok: false,
      status: mapping.status,
      reason: mapping.reason ?? "Element could not be mapped to editable source.",
    };
  }

  const { node, filePath, fileContent, fileHash, locator } = mapping;
  const op = input.operation;
  let updatedContent = fileContent;
  let summary = "";

  if (op.kind === "setText") {
    if (node.selfClosing || node.childrenStart === null || node.childrenEnd === null) {
      return {
        ok: false,
        status: "invalid",
        reason: `<${node.tagName}> is self-closing and cannot hold text content.`,
      };
    }
    if (node.hasElementChildren || node.hasExpressionChildren) {
      return {
        ok: false,
        status: "invalid",
        reason: `<${node.tagName}> contains nested elements or dynamic expressions. Select a leaf text element or edit in CodeMirror to avoid overwriting child nodes.`,
      };
    }
    const textCheck = sanitizeTextForSource(op.text, node.fileKind);
    if (!textCheck.valid) {
      return {
        ok: false,
        status: "invalid",
        reason: textCheck.reason ?? "Invalid text.",
      };
    }
    updatedContent =
      fileContent.slice(0, node.childrenStart) +
      textCheck.text +
      fileContent.slice(node.childrenEnd);
    summary = `Update text of <${node.tagName}> in ${filePath}:${node.line}`;
  } else if (op.kind === "setStyle") {
    const res = applyStylesToNode(fileContent, node, { [op.property]: op.value });
    if (!res.ok) {
      return { ok: false, status: "invalid", reason: res.reason };
    }
    updatedContent = res.updatedContent;
    summary = `Set ${toKebabCaseCssProperty(op.property)} on <${node.tagName}> in ${filePath}:${node.line}`;
  } else if (op.kind === "setStyles") {
    const res = applyStylesToNode(fileContent, node, op.styles);
    if (!res.ok) {
      return { ok: false, status: "invalid", reason: res.reason };
    }
    updatedContent = res.updatedContent;
    const keys = Object.keys(op.styles).map(toKebabCaseCssProperty).join(", ");
    summary = `Update styles (${keys}) on <${node.tagName}> in ${filePath}:${node.line}`;
  } else if (op.kind === "setClass") {
    const res = applyClassNameToNode(
      fileContent,
      node,
      op.className,
      op.viewport ?? input.viewport
    );
    if (!res.ok) {
      return { ok: false, status: "invalid", reason: res.reason };
    }
    updatedContent = res.updatedContent;
    summary = `Update classes on <${node.tagName}> in ${filePath}:${node.line}`;
  } else if (op.kind === "insertElement") {
    const built = buildInsertedElementMarkup(
      node.fileKind,
      op.tagName,
      op.text,
      op.className,
      op.styles
    );
    if (!built.ok) {
      return { ok: false, status: "invalid", reason: built.reason };
    }
    const indent = getLineIndentation(fileContent, node.openStart);
    if (op.position === "inside") {
      if (node.selfClosing || node.childrenEnd === null) {
        return {
          ok: false,
          status: "invalid",
          reason: `Cannot insert inside self-closing <${node.tagName}>.`,
        };
      }
      const childIndent = indent + "  ";
      updatedContent =
        fileContent.slice(0, node.childrenEnd) +
        `\n${childIndent}${built.markup}\n${indent}` +
        fileContent.slice(node.childrenEnd);
    } else if (op.position === "before") {
      updatedContent =
        fileContent.slice(0, node.openStart) +
        `${built.markup}\n${indent}` +
        fileContent.slice(node.openStart);
    } else {
      updatedContent =
        fileContent.slice(0, node.closeEnd) +
        `\n${indent}${built.markup}` +
        fileContent.slice(node.closeEnd);
    }
    summary = `Insert <${op.tagName}> ${op.position} <${node.tagName}> in ${filePath}:${node.line}`;
  } else if (op.kind === "deleteElement") {
    // Remove the exact element node; if it occupies its own line, trim the leading indent + trailing newline
    let removeStart = node.openStart;
    let removeEnd = node.closeEnd;
    const lineStart = fileContent.lastIndexOf("\n", Math.max(0, removeStart - 1)) + 1;
    const beforeOnLine = fileContent.slice(lineStart, removeStart);
    const nextNewline = fileContent.indexOf("\n", removeEnd);
    const afterOnLine =
      nextNewline === -1
        ? fileContent.slice(removeEnd)
        : fileContent.slice(removeEnd, nextNewline);

    if (/^[ \t]*$/.test(beforeOnLine) && /^[ \t]*$/.test(afterOnLine)) {
      removeStart = lineStart;
      removeEnd = nextNewline === -1 ? fileContent.length : nextNewline + 1;
    }

    updatedContent =
      fileContent.slice(0, removeStart) + fileContent.slice(removeEnd);
    summary = `Delete <${node.tagName}> at ${filePath}:${node.line}`;
  }

  const updatedHash = computeContentHash(updatedContent);
  const diff = computeFileDiff(fileContent, updatedContent);

  return {
    ok: true,
    plan: {
      filePath,
      originalContent: fileContent,
      updatedContent,
      originalHash: fileHash,
      updatedHash,
      summary,
      diff,
      operation: op,
      locator,
      viewport: input.viewport,
    },
  };
}
