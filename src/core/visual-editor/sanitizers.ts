import {
  PathValidationError,
  validateRelativeFilePath,
} from "../filesystem/pathValidation";
import type { AllowedInsertTag, SourceLocator } from "./contracts";

/**
 * Strict allowlist of safe CSS properties (in canonical kebab-case) that the
 * Visual Properties Inspector is permitted to write to source.
 */
export const ALLOWED_CSS_PROPERTIES: ReadonlySet<string> = new Set([
  "width",
  "min-width",
  "max-width",
  "height",
  "min-height",
  "max-height",
  "display",
  "position",
  "top",
  "right",
  "bottom",
  "left",
  "z-index",
  "overflow",
  "margin",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "padding",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "flex",
  "flex-direction",
  "flex-wrap",
  "justify-content",
  "align-items",
  "align-self",
  "gap",
  "row-gap",
  "column-gap",
  "grid-template-columns",
  "grid-template-rows",
  "font-size",
  "font-weight",
  "font-family",
  "line-height",
  "letter-spacing",
  "text-align",
  "text-decoration",
  "text-transform",
  "color",
  "background",
  "background-color",
  "border",
  "border-width",
  "border-style",
  "border-color",
  "border-radius",
  "box-shadow",
  "opacity",
  "visibility",
]);

/**
 * Strict allowlist of HTML/JSX tags that may be inserted visually.
 * Never permits script, iframe, object, embed, style, link, meta, or svg.
 */
export const ALLOWED_INSERT_TAGS: ReadonlySet<AllowedInsertTag> = new Set([
  "div",
  "section",
  "article",
  "header",
  "footer",
  "main",
  "nav",
  "p",
  "h1",
  "h2",
  "h3",
  "span",
  "button",
  "a",
  "img",
  "ul",
  "li",
]);

const DANGEROUS_CSS_VALUE_PATTERNS: readonly RegExp[] = [
  /expression\s*\(/i,
  /javascript\s*:/i,
  /vbscript\s*:/i,
  /data\s*:\s*text\/html/i,
  /@import/i,
  /<\/style/i,
  /behavior\s*:/i,
  /-moz-binding/i,
  /url\s*\(\s*["']?\s*(?:javascript|vbscript|data\s*:\s*text\/html)/i,
  /[;{}<>]/,
  /\/\*|\*\//,
  /\r|\n|\0/,
];

const DANGEROUS_CLASS_PATTERNS: readonly RegExp[] = [
  /[<>"'`{};\r\n\0]/,
  /javascript\s*:/i,
  /^on[a-z]+=/i,
];

const SAFE_CLASS_TOKEN_RE = /^[A-Za-z0-9_:/\-.[\]#%(),!+]+$/;

const MAX_TEXT_LENGTH = 4000;
const MAX_CSS_VALUE_LENGTH = 240;
const MAX_CLASS_LENGTH = 600;

export function toKebabCaseCssProperty(prop: string): string {
  const trimmed = prop.trim();
  if (!trimmed) return "";
  return trimmed
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase();
}

export function toCamelCaseCssProperty(prop: string): string {
  const kebab = toKebabCaseCssProperty(prop);
  return kebab.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
}

export function validateCssProperty(rawProperty: string): {
  valid: boolean;
  kebab: string;
  camel: string;
  reason?: string;
} {
  const kebab = toKebabCaseCssProperty(rawProperty);
  if (!kebab || !ALLOWED_CSS_PROPERTIES.has(kebab)) {
    return {
      valid: false,
      kebab,
      camel: "",
      reason: `CSS property "${rawProperty}" is not in the visual editor allowlist.`,
    };
  }
  return {
    valid: true,
    kebab,
    camel: toCamelCaseCssProperty(kebab),
  };
}

export function sanitizeCssValue(
  rawProperty: string,
  rawValue: string
): { valid: boolean; value: string; reason?: string } {
  const propCheck = validateCssProperty(rawProperty);
  if (!propCheck.valid) {
    return { valid: false, value: "", reason: propCheck.reason };
  }

  if (typeof rawValue !== "string") {
    return { valid: false, value: "", reason: "CSS value must be a string." };
  }

  const trimmed = rawValue.trim();
  if (trimmed.length > MAX_CSS_VALUE_LENGTH) {
    return {
      valid: false,
      value: "",
      reason: `CSS value exceeds maximum length (${MAX_CSS_VALUE_LENGTH}).`,
    };
  }

  // Empty string is valid and means "remove property"
  if (trimmed === "") {
    return { valid: true, value: "" };
  }

  for (const pattern of DANGEROUS_CSS_VALUE_PATTERNS) {
    if (pattern.test(trimmed)) {
      return {
        valid: false,
        value: "",
        reason: `Rejected unsafe CSS value for "${propCheck.kebab}".`,
      };
    }
  }

  // Disallow unmatched quotes or backslashes that could escape string literals
  if (trimmed.includes("\\") || trimmed.includes("\"") || trimmed.includes("'")) {
    return {
      valid: false,
      value: "",
      reason: `CSS value for "${propCheck.kebab}" cannot contain quotes or backslashes.`,
    };
  }

  return { valid: true, value: trimmed };
}

export function sanitizeClassName(raw: string): {
  valid: boolean;
  className: string;
  reason?: string;
} {
  if (typeof raw !== "string") {
    return { valid: false, className: "", reason: "Class name must be a string." };
  }
  const normalized = raw.trim().replace(/\s+/g, " ");
  if (normalized.length > MAX_CLASS_LENGTH) {
    return {
      valid: false,
      className: "",
      reason: `Class list exceeds maximum length (${MAX_CLASS_LENGTH}).`,
    };
  }
  if (!normalized) {
    return { valid: true, className: "" };
  }
  for (const pattern of DANGEROUS_CLASS_PATTERNS) {
    if (pattern.test(normalized)) {
      return {
        valid: false,
        className: "",
        reason: "Class name contains disallowed characters or unsafe tokens.",
      };
    }
  }
  const tokens = normalized.split(" ");
  for (const token of tokens) {
    if (!SAFE_CLASS_TOKEN_RE.test(token)) {
      return {
        valid: false,
        className: "",
        reason: `Invalid class token "${token}".`,
      };
    }
  }
  return { valid: true, className: normalized };
}

export function sanitizeTextForSource(
  raw: string,
  fileKind: "jsx" | "html"
): { valid: boolean; text: string; reason?: string } {
  if (typeof raw !== "string") {
    return { valid: false, text: "", reason: "Text content must be a string." };
  }
  if (raw.includes("\0")) {
    return { valid: false, text: "", reason: "Text content cannot contain null bytes." };
  }
  if (raw.length > MAX_TEXT_LENGTH) {
    return {
      valid: false,
      text: "",
      reason: `Text content exceeds maximum length (${MAX_TEXT_LENGTH}).`,
    };
  }

  if (fileKind === "html") {
    const escaped = raw
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
    return { valid: true, text: escaped };
  }

  // For JSX text children, escape characters that would open JSX tags or expressions
  const escapedJsx = raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\{/g, "&#123;")
    .replace(/\}/g, "&#125;");
  return { valid: true, text: escapedJsx };
}

export function validateInsertTag(rawTag: string): {
  valid: boolean;
  tagName?: AllowedInsertTag;
  reason?: string;
} {
  const lower = typeof rawTag === "string" ? rawTag.trim().toLowerCase() : "";
  if (!ALLOWED_INSERT_TAGS.has(lower as AllowedInsertTag)) {
    return {
      valid: false,
      reason: `Element tag "<${rawTag}>" is not allowed for visual insertion.`,
    };
  }
  return { valid: true, tagName: lower as AllowedInsertTag };
}

/**
 * Parses and validates a data-nova-source locator ("relative/path.tsx:line:column").
 * Enforces canonical project path validation to prevent path traversal.
 */
export function parseAndValidateSourceLocator(
  rawLocator: string | null | undefined,
  tagName?: string
): { valid: true; locator: SourceLocator } | { valid: false; reason: string } {
  if (!rawLocator || typeof rawLocator !== "string") {
    return { valid: false, reason: "Element does not carry a source location marker." };
  }

  const trimmed = rawLocator.trim();
  const match = /^(.+):(\d+):(\d+)$/.exec(trimmed);
  if (!match) {
    return { valid: false, reason: `Malformed source locator "${trimmed}".` };
  }

  const rawPath = match[1] ?? "";
  const line = Number(match[2]);
  const column = Number(match[3]);

  if (!Number.isInteger(line) || line < 1 || !Number.isInteger(column) || column < 1) {
    return { valid: false, reason: "Source locator line/column must be positive integers." };
  }

  let normalizedPath: string;
  try {
    normalizedPath = validateRelativeFilePath(rawPath);
  } catch (err) {
    const msg = err instanceof PathValidationError ? err.message : "Invalid file path.";
    return { valid: false, reason: `Invalid source file path: ${msg}` };
  }

  return {
    valid: true,
    locator: {
      filePath: normalizedPath,
      line,
      column,
      tagName: tagName?.trim() || undefined,
      raw: `${normalizedPath}:${line}:${column}`,
    },
  };
}

/**
 * Deterministic 64-bit FNV-1a content hash usable in both browser and Node.js
 * without requiring node:crypto. Used to detect stale mappings and concurrent edits.
 */
export function computeContentHash(content: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < content.length; i += 1) {
    const ch = content.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, "0");
  const part2 = (h2 >>> 0).toString(16).padStart(8, "0");
  return `${part1}${part2}`;
}
