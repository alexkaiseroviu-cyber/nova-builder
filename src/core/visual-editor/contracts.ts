import type { ComputedFileDiff } from "../filesystem/diff.js";
import type { PreviewViewport } from "../runtime/contracts.js";

export type VisualEditorMode = "preview" | "edit";

export type SourceFileKind = "jsx" | "html" | "unsupported";

export interface SourceLocator {
  /** Normalized relative project path (e.g. "src/App.tsx" or "index.html") */
  filePath: string;
  /** 1-based line number of the opening tag */
  line: number;
  /** 1-based column number of the opening tag */
  column: number;
  /** Optional tag name reported by instrumentation or DOM */
  tagName?: string;
  /** Raw locator string "filePath:line:column" */
  raw: string;
}

export interface ParsedAttribute {
  name: string;
  nameStart: number;
  nameEnd: number;
  /** Start offset of the entire attribute (from nameStart or spread start) */
  start: number;
  /** End offset of the entire attribute */
  end: number;
  /** Start offset of the attribute value (including quotes or braces), if any */
  valueStart: number | null;
  /** End offset of the attribute value (including quotes or braces), if any */
  valueEnd: number | null;
  /** Raw value including quotes/braces, or null for boolean attributes */
  rawValue: string | null;
  kind: "string" | "expression" | "boolean" | "spread";
}

export interface ParsedElementNode {
  tagName: string;
  fileKind: "jsx" | "html";
  openStart: number;
  openEnd: number;
  closeStart: number | null;
  closeEnd: number;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  selfClosing: boolean;
  attributes: ParsedAttribute[];
  /** Character range of inner children (between openEnd and closeStart) */
  childrenStart: number | null;
  childrenEnd: number | null;
  hasElementChildren: boolean;
  /** Direct inner text if the element has no child elements and no JSX expressions */
  directText: string | null;
  /** Whether inner content contains JSX expressions like {title} */
  hasExpressionChildren: boolean;
}

export type SourceMappingStatus = "mapped" | "unmapped" | "stale" | "conflict";

export interface SourceMappingResult {
  status: SourceMappingStatus;
  locator: SourceLocator | null;
  filePath: string | null;
  fileKind: SourceFileKind;
  fileContent: string | null;
  fileHash: string | null;
  node: ParsedElementNode | null;
  reason: string | null;
}

export interface VisualBoundingRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface VisualComputedStyles {
  width: string;
  height: string;
  display: string;
  position: string;
  marginTop: string;
  marginRight: string;
  marginBottom: string;
  marginLeft: string;
  paddingTop: string;
  paddingRight: string;
  paddingBottom: string;
  paddingLeft: string;
  flexDirection: string;
  justifyContent: string;
  alignItems: string;
  gap: string;
  gridTemplateColumns: string;
  fontSize: string;
  fontWeight: string;
  lineHeight: string;
  textAlign: string;
  color: string;
  backgroundColor: string;
  border: string;
  borderRadius: string;
  boxShadow: string;
  opacity: string;
  visibility: string;
}

export interface VisualTreeNode {
  id: string;
  tagName: string;
  semanticRole: string;
  label: string;
  textPreview: string;
  className: string;
  sourceLocator: string | null;
  mapped: boolean;
  unmappedReason: string | null;
  depth: number;
  children: VisualTreeNode[];
}

export interface SelectedVisualElement {
  id: string;
  tagName: string;
  semanticRole: string;
  idAttr: string;
  className: string;
  textContent: string;
  directText: string;
  hasChildElements: boolean;
  inlineStyle: Record<string, string>;
  computedStyles: VisualComputedStyles;
  rect: VisualBoundingRect;
  sourceLocator: string | null;
  parentId: string | null;
  childIds: string[];
  mapped: boolean;
  unmappedReason: string | null;
}

export type AllowedInsertTag =
  | "div"
  | "section"
  | "article"
  | "header"
  | "footer"
  | "main"
  | "nav"
  | "p"
  | "h1"
  | "h2"
  | "h3"
  | "span"
  | "button"
  | "a"
  | "img"
  | "ul"
  | "li";

export type VisualEditOperation =
  | {
      kind: "setText";
      text: string;
    }
  | {
      kind: "setStyle";
      property: string;
      value: string;
      viewport?: PreviewViewport;
    }
  | {
      kind: "setStyles";
      styles: Record<string, string>;
      viewport?: PreviewViewport;
    }
  | {
      kind: "setClass";
      className: string;
      viewport?: PreviewViewport;
    }
  | {
      kind: "insertElement";
      position: "inside" | "before" | "after";
      tagName: AllowedInsertTag;
      text?: string;
      className?: string;
      styles?: Record<string, string>;
    }
  | {
      kind: "deleteElement";
    };

export interface VisualEditPlan {
  filePath: string;
  originalContent: string;
  updatedContent: string;
  originalHash: string;
  updatedHash: string;
  summary: string;
  diff: ComputedFileDiff;
  operation: VisualEditOperation;
  locator: SourceLocator;
  viewport?: PreviewViewport;
}

export type VisualEditPlanResult =
  | {
      ok: true;
      plan: VisualEditPlan;
    }
  | {
      ok: false;
      status: SourceMappingStatus | "invalid";
      reason: string;
    };

export interface VisualEditTransaction {
  id: string;
  groupKey: string;
  timestamp: string;
  summary: string;
  filePath: string;
  beforeContent: string;
  afterContent: string;
  beforeHash: string;
  afterHash: string;
  operations: VisualEditOperation[];
  viewport: PreviewViewport;
}

export interface ProjectFileSnapshot {
  path: string;
  content: string;
}

/** Messages sent from the sandboxed preview iframe to the NOVA Workspace host */
export type PreviewToHostVisualMessage =
  | {
      type: "nova:visual-ready";
      token: string;
      tree: VisualTreeNode[];
      selected: SelectedVisualElement | null;
    }
  | {
      type: "nova:visual-tree";
      token: string;
      tree: VisualTreeNode[];
    }
  | {
      type: "nova:visual-selection";
      token: string;
      selected: SelectedVisualElement | null;
    }
  | {
      type: "nova:visual-escape";
      token: string;
    };

/** Commands sent from the NOVA Workspace host to the sandboxed preview iframe */
export type HostToPreviewVisualMessage =
  | {
      type: "nova:visual-set-mode";
      token: string;
      mode: VisualEditorMode;
    }
  | {
      type: "nova:visual-select-id";
      token: string;
      elementId: string | null;
    }
  | {
      type: "nova:visual-select-locator";
      token: string;
      locator: string | null;
    }
  | {
      type: "nova:visual-hover-id";
      token: string;
      elementId: string | null;
    }
  | {
      type: "nova:visual-request-tree";
      token: string;
    }
  | {
      type: "nova:visual-set-viewport";
      token: string;
      viewport: PreviewViewport;
    };
