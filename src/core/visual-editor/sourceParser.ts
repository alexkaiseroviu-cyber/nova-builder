import type {
  ParsedAttribute,
  ParsedElementNode,
  SourceFileKind,
} from "./contracts.js";

const HTML_VOID_ELEMENTS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

const HTML_RAW_TEXT_ELEMENTS = new Set(["script", "style"]);

export function detectSourceFileKind(filePath: string): SourceFileKind {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".tsx") || lower.endsWith(".jsx")) return "jsx";
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "html";
  return "unsupported";
}

function buildLineStarts(content: string): number[] {
  const starts = [0];
  for (let i = 0; i < content.length; i += 1) {
    if (content.charCodeAt(i) === 10) {
      starts.push(i + 1);
    }
  }
  return starts;
}

export function offsetToLineColumn(
  lineStarts: readonly number[],
  offset: number
): { line: number; column: number } {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const start = lineStarts[mid] ?? 0;
    if (start <= offset) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const lineIndex = Math.max(0, hi);
  const lineStart = lineStarts[lineIndex] ?? 0;
  return {
    line: lineIndex + 1,
    column: offset - lineStart + 1,
  };
}

function isIdentStart(ch: string): boolean {
  return /[A-Za-z_$]/.test(ch);
}

function isTagNameChar(ch: string): boolean {
  return /[A-Za-z0-9_.:$-]/.test(ch);
}

function isAttrNameChar(ch: string): boolean {
  return /[A-Za-z0-9_:-]/.test(ch);
}

function skipWhitespace(src: string, idx: number): number {
  let i = idx;
  while (i < src.length && /\s/.test(src[i] ?? "")) {
    i += 1;
  }
  return i;
}

/**
 * Skips a quoted string literal ("..." or '...') starting at quoteIdx.
 * Returns the index immediately after the closing quote.
 */
function skipQuotedString(src: string, quoteIdx: number): number {
  const quote = src[quoteIdx];
  let i = quoteIdx + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === quote) {
      return i + 1;
    }
    i += 1;
  }
  return src.length;
}

/**
 * Skips a JS template literal starting at backtickIdx, handling nested ${...}.
 */
function skipTemplateLiteral(src: string, backtickIdx: number): number {
  let i = backtickIdx + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "`") {
      return i + 1;
    }
    if (ch === "$" && src[i + 1] === "{") {
      i = skipBalancedBraces(src, i + 1);
      continue;
    }
    i += 1;
  }
  return src.length;
}

/**
 * Skips a balanced JS/JSX brace block { ... } starting at openBraceIdx.
 * Returns index immediately after the matching '}'.
 */
function skipBalancedBraces(src: string, openBraceIdx: number): number {
  let depth = 0;
  let i = openBraceIdx;
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < src.length && src[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      i = skipQuotedString(src, i);
      continue;
    }
    if (ch === "`") {
      i = skipTemplateLiteral(src, i);
      continue;
    }
    if (ch === "{") {
      depth += 1;
      i += 1;
      continue;
    }
    if (ch === "}") {
      depth -= 1;
      i += 1;
      if (depth === 0) return i;
      continue;
    }
    i += 1;
  }
  return src.length;
}

/**
 * Heuristic check to avoid misinterpreting TypeScript generic type arguments
 * (like useState<string>(...) or Array<number>) or comparisons (a < b) as JSX tags.
 */
function canStartJsxTag(src: string, ltIndex: number): boolean {
  let j = ltIndex - 1;
  while (j >= 0 && /\s/.test(src[j] ?? "")) {
    j -= 1;
  }
  if (j < 0) return true;
  const prev = src[j] ?? "";
  if (
    prev === "(" ||
    prev === "[" ||
    prev === "{" ||
    prev === "," ||
    prev === ";" ||
    prev === ":" ||
    prev === "?" ||
    prev === "=" ||
    prev === ">" ||
    prev === "&" ||
    prev === "|" ||
    prev === "!"
  ) {
    return true;
  }
  // Check preceding keyword (return, case, yield, await, default)
  let wordStart = j;
  while (wordStart >= 0 && /[A-Za-z0-9_$]/.test(src[wordStart] ?? "")) {
    wordStart -= 1;
  }
  const word = src.slice(wordStart + 1, j + 1);
  if (
    word === "return" ||
    word === "case" ||
    word === "yield" ||
    word === "await" ||
    word === "default"
  ) {
    return true;
  }
  return false;
}

interface ParsedOpeningTag {
  tagName: string;
  openStart: number;
  openEnd: number;
  selfClosing: boolean;
  attributes: ParsedAttribute[];
}

function tryParseOpeningTag(
  src: string,
  ltIndex: number,
  fileKind: "jsx" | "html"
): ParsedOpeningTag | null {
  let i = ltIndex + 1;
  const first = src[i];
  if (!first || !isIdentStart(first)) return null;

  const nameStart = i;
  while (i < src.length && isTagNameChar(src[i] ?? "")) {
    i += 1;
  }
  const tagName = src.slice(nameStart, i);
  if (!tagName) return null;

  // In JSX, verify the character after tag name is whitespace, '/', or '>'
  const afterName = src[i] ?? "";
  if (afterName !== ">" && afterName !== "/" && !/\s/.test(afterName)) {
    return null;
  }

  const attributes: ParsedAttribute[] = [];
  while (i < src.length) {
    i = skipWhitespace(src, i);
    const ch = src[i];
    if (!ch) return null;

    if (ch === ">") {
      return {
        tagName,
        openStart: ltIndex,
        openEnd: i + 1,
        selfClosing: fileKind === "html" && HTML_VOID_ELEMENTS.has(tagName.toLowerCase()),
        attributes,
      };
    }

    if (ch === "/" && src[i + 1] === ">") {
      return {
        tagName,
        openStart: ltIndex,
        openEnd: i + 2,
        selfClosing: true,
        attributes,
      };
    }

    // JSX spread attribute {...props}
    if (fileKind === "jsx" && ch === "{") {
      const spreadStart = i;
      const spreadEnd = skipBalancedBraces(src, i);
      attributes.push({
        name: "...",
        nameStart: spreadStart,
        nameEnd: spreadEnd,
        start: spreadStart,
        end: spreadEnd,
        valueStart: spreadStart,
        valueEnd: spreadEnd,
        rawValue: src.slice(spreadStart, spreadEnd),
        kind: "spread",
      });
      i = spreadEnd;
      continue;
    }

    if (!isIdentStart(ch)) {
      // Not a valid opening tag (likely a TS generic or comparison expression)
      return null;
    }

    const attrStart = i;
    while (i < src.length && isAttrNameChar(src[i] ?? "")) {
      i += 1;
    }
    const attrNameEnd = i;
    const attrName = src.slice(attrStart, attrNameEnd);

    let eqPos = skipWhitespace(src, i);
    if (src[eqPos] !== "=") {
      attributes.push({
        name: attrName,
        nameStart: attrStart,
        nameEnd: attrNameEnd,
        start: attrStart,
        end: attrNameEnd,
        valueStart: null,
        valueEnd: null,
        rawValue: null,
        kind: "boolean",
      });
      i = eqPos;
      continue;
    }

    eqPos = skipWhitespace(src, eqPos + 1);
    const valStart = eqPos;
    const valCh = src[valStart];
    if (valCh === '"' || valCh === "'") {
      const valEnd = skipQuotedString(src, valStart);
      attributes.push({
        name: attrName,
        nameStart: attrStart,
        nameEnd: attrNameEnd,
        start: attrStart,
        end: valEnd,
        valueStart: valStart,
        valueEnd: valEnd,
        rawValue: src.slice(valStart, valEnd),
        kind: "string",
      });
      i = valEnd;
      continue;
    }

    if (fileKind === "jsx" && valCh === "{") {
      const valEnd = skipBalancedBraces(src, valStart);
      attributes.push({
        name: attrName,
        nameStart: attrStart,
        nameEnd: attrNameEnd,
        start: attrStart,
        end: valEnd,
        valueStart: valStart,
        valueEnd: valEnd,
        rawValue: src.slice(valStart, valEnd),
        kind: "expression",
      });
      i = valEnd;
      continue;
    }

    if (fileKind === "html" && valCh && !/\s|>/.test(valCh)) {
      let valEnd = valStart;
      while (valEnd < src.length && !/\s|>/.test(src[valEnd] ?? "")) {
        valEnd += 1;
      }
      attributes.push({
        name: attrName,
        nameStart: attrStart,
        nameEnd: attrNameEnd,
        start: attrStart,
        end: valEnd,
        valueStart: valStart,
        valueEnd: valEnd,
        rawValue: src.slice(valStart, valEnd),
        kind: "string",
      });
      i = valEnd;
      continue;
    }

    return null;
  }

  return null;
}

function tryParseClosingTag(
  src: string,
  ltIndex: number
): { tagName: string; closeStart: number; closeEnd: number } | null {
  if (src[ltIndex] !== "<" || src[ltIndex + 1] !== "/") return null;
  let i = skipWhitespace(src, ltIndex + 2);
  const nameStart = i;
  while (i < src.length && isTagNameChar(src[i] ?? "")) {
    i += 1;
  }
  const tagName = src.slice(nameStart, i);
  if (!tagName) return null;
  i = skipWhitespace(src, i);
  if (src[i] !== ">") return null;
  return {
    tagName,
    closeStart: ltIndex,
    closeEnd: i + 1,
  };
}

/**
 * Deterministically parses JSX/TSX or HTML elements from source code with
 * exact character offsets and 1-based line/column positions.
 */
export function parseSourceElements(
  content: string,
  fileKind: "jsx" | "html"
): ParsedElementNode[] {
  const lineStarts = buildLineStarts(content);
  const nodes: ParsedElementNode[] = [];
  const stack: Array<{
    node: ParsedElementNode;
    hadChildElement: boolean;
    hadExpression: boolean;
  }> = [];

  let i = 0;
  while (i < content.length) {
    const ch = content[i];
    const next = content[i + 1];

    // HTML comments
    if (fileKind === "html" && content.startsWith("<!--", i)) {
      const endComment = content.indexOf("-->", i + 4);
      i = endComment === -1 ? content.length : endComment + 3;
      continue;
    }

    // HTML doctype / processing instructions
    if (fileKind === "html" && ch === "<" && (next === "!" || next === "?")) {
      const end = content.indexOf(">", i + 2);
      i = end === -1 ? content.length : end + 1;
      continue;
    }

    // JS/TS comments & strings when outside JSX text children
    if (fileKind === "jsx" && stack.length === 0) {
      if (ch === "/" && next === "/") {
        i += 2;
        while (i < content.length && content[i] !== "\n") i += 1;
        continue;
      }
      if (ch === "/" && next === "*") {
        i += 2;
        while (i < content.length && !(content[i] === "*" && content[i + 1] === "/")) {
          i += 1;
        }
        i += 2;
        continue;
      }
      if (ch === '"' || ch === "'") {
        i = skipQuotedString(content, i);
        continue;
      }
      if (ch === "`") {
        i = skipTemplateLiteral(content, i);
        continue;
      }
    }

    // JSX expression inside an element's children: { ... }
    // Note: an expression may itself contain nested JSX elements (e.g. {items.map(x => <li>...</li>)})
    // so we mark the parent as having expression children, and continue scanning inside it!
    if (fileKind === "jsx" && stack.length > 0 && ch === "{") {
      const top = stack[stack.length - 1];
      if (top) top.hadExpression = true;
      // Skip JS comments/strings inside expression, but allow nested JSX tags to be parsed
      i += 1;
      continue;
    }

    if (ch === "<") {
      // Closing tag
      if (next === "/") {
        const closing = tryParseClosingTag(content, i);
        if (closing) {
          // Match nearest open tag on stack
          for (let s = stack.length - 1; s >= 0; s -= 1) {
            const entry = stack[s];
            if (
              entry &&
              (fileKind === "html"
                ? entry.node.tagName.toLowerCase() === closing.tagName.toLowerCase()
                : entry.node.tagName === closing.tagName)
            ) {
              entry.node.closeStart = closing.closeStart;
              entry.node.closeEnd = closing.closeEnd;
              const endPos = offsetToLineColumn(lineStarts, closing.closeEnd);
              entry.node.endLine = endPos.line;
              entry.node.endColumn = endPos.column;
              entry.node.childrenStart = entry.node.openEnd;
              entry.node.childrenEnd = closing.closeStart;
              entry.node.hasElementChildren = entry.hadChildElement;
              entry.node.hasExpressionChildren = entry.hadExpression;
              if (!entry.hadChildElement && !entry.hadExpression) {
                entry.node.directText = content.slice(
                  entry.node.openEnd,
                  closing.closeStart
                );
              }
              stack.splice(s);
              break;
            }
          }
          i = closing.closeEnd;
          continue;
        }
      }

      // Opening tag
      if (fileKind === "html" || stack.length > 0 || canStartJsxTag(content, i)) {
        const opening = tryParseOpeningTag(content, i, fileKind);
        if (opening) {
          const startPos = offsetToLineColumn(lineStarts, opening.openStart);
          const endPos = offsetToLineColumn(lineStarts, opening.openEnd);
          const node: ParsedElementNode = {
            tagName: opening.tagName,
            fileKind,
            openStart: opening.openStart,
            openEnd: opening.openEnd,
            closeStart: opening.selfClosing ? null : null,
            closeEnd: opening.openEnd,
            line: startPos.line,
            column: startPos.column,
            endLine: endPos.line,
            endColumn: endPos.column,
            selfClosing: opening.selfClosing,
            attributes: opening.attributes,
            childrenStart: null,
            childrenEnd: null,
            hasElementChildren: false,
            directText: null,
            hasExpressionChildren: false,
          };

          if (stack.length > 0) {
            const parent = stack[stack.length - 1];
            if (parent) parent.hadChildElement = true;
          }

          nodes.push(node);

          // Skip raw HTML <script> or <style> bodies
          if (
            fileKind === "html" &&
            !opening.selfClosing &&
            HTML_RAW_TEXT_ELEMENTS.has(opening.tagName.toLowerCase())
          ) {
            const closeRe = new RegExp(`</${opening.tagName}\\s*>`, "i");
            const rest = content.slice(opening.openEnd);
            const match = closeRe.exec(rest);
            if (match) {
              const closeStart = opening.openEnd + match.index;
              const closeEnd = closeStart + match[0].length;
              node.closeStart = closeStart;
              node.closeEnd = closeEnd;
              const rawEnd = offsetToLineColumn(lineStarts, closeEnd);
              node.endLine = rawEnd.line;
              node.endColumn = rawEnd.column;
              node.childrenStart = opening.openEnd;
              node.childrenEnd = closeStart;
              i = closeEnd;
              continue;
            }
          }

          if (!opening.selfClosing) {
            stack.push({
              node,
              hadChildElement: false,
              hadExpression: false,
            });
          }

          i = opening.openEnd;
          continue;
        }
      }
    }

    i += 1;
  }

  return nodes;
}
