import type {
  HostToPreviewVisualMessage,
  PreviewToHostVisualMessage,
  SelectedVisualElement,
  VisualTreeNode,
} from "./contracts.js";

/**
 * Strictly validates an incoming postMessage event from the preview iframe.
 * Enforces exact origin match, exact runtime channel token match, and message schema.
 */
export function validatePreviewVisualMessage(
  eventOrigin: string,
  expectedOrigin: string | null,
  expectedToken: string | null | undefined,
  rawData: unknown
): PreviewToHostVisualMessage | null {
  if (!expectedOrigin || !expectedToken) return null;
  if (eventOrigin !== expectedOrigin) return null;
  if (!rawData || typeof rawData !== "object") return null;

  const data = rawData as Record<string, unknown>;
  if (data.token !== expectedToken) return null;

  if (data.type === "nova:visual-escape") {
    return {
      type: "nova:visual-escape",
      token: expectedToken,
    };
  }

  if (data.type === "nova:visual-tree" && Array.isArray(data.tree)) {
    return {
      type: "nova:visual-tree",
      token: expectedToken,
      tree: data.tree as VisualTreeNode[],
    };
  }

  if (data.type === "nova:visual-selection") {
    const selected =
      data.selected && typeof data.selected === "object"
        ? (data.selected as SelectedVisualElement)
        : null;
    return {
      type: "nova:visual-selection",
      token: expectedToken,
      selected,
    };
  }

  if (data.type === "nova:visual-ready" && Array.isArray(data.tree)) {
    const selected =
      data.selected && typeof data.selected === "object"
        ? (data.selected as SelectedVisualElement)
        : null;
    return {
      type: "nova:visual-ready",
      token: expectedToken,
      tree: data.tree as VisualTreeNode[],
      selected,
    };
  }

  return null;
}

/**
 * Posts a token-authenticated Visual Editor command to the preview iframe,
 * targeting only its validated origin.
 */
export function postVisualCommandToPreview(
  iframe: { contentWindow?: { postMessage(message: unknown, targetOrigin: string): void } | null } | null,
  targetOrigin: string | null,
  message: HostToPreviewVisualMessage
): boolean {
  if (!iframe || !iframe.contentWindow || !targetOrigin) {
    return false;
  }
  try {
    iframe.contentWindow.postMessage(message, targetOrigin);
    return true;
  } catch {
    return false;
  }
}

/**
 * Builds the self-contained, zero-remote-script, zero-eval Visual Editor bridge
 * script injected ONLY by the local dev preview worker.
 */
export function buildVisualEditorBridgeScript(runtimeToken: string): string {
  const safeToken = JSON.stringify(runtimeToken);
  return `
<script data-nova-visual-bridge="true">
(function () {
  var TOKEN = ${safeToken};
  var mode = "preview";
  var selectedEl = null;
  var hoveredEl = null;
  var lastSelectedLocator = null;
  var idCounter = 0;
  var idToElement = new Map();
  var elementToId = new WeakMap();

  var SKIP_TAGS = {
    SCRIPT: 1,
    STYLE: 1,
    LINK: 1,
    META: 1,
    NOSCRIPT: 1,
    HEAD: 1,
    TITLE: 1
  };

  function postToHost(payload) {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage(
          Object.assign({ token: TOKEN }, payload),
          "*"
        );
      }
    } catch (_) {}
  }

  function isOverlayElement(el) {
    return !!(el && el.closest && el.closest('[data-nova-overlay="true"]'));
  }

  function ensureId(el) {
    var existing = elementToId.get(el);
    if (existing) return existing;
    idCounter += 1;
    var nextId = "nv-" + idCounter;
    elementToId.set(el, nextId);
    idToElement.set(nextId, el);
    return nextId;
  }

  function getDirectText(el) {
    var out = "";
    for (var i = 0; i < el.childNodes.length; i += 1) {
      var node = el.childNodes[i];
      if (node && node.nodeType === 3) {
        out += node.nodeValue || "";
      }
    }
    return out.trim();
  }

  function hasChildElements(el) {
    for (var i = 0; i < el.children.length; i += 1) {
      var child = el.children[i];
      if (child && !isOverlayElement(child) && !SKIP_TAGS[child.tagName]) {
        return true;
      }
    }
    return false;
  }

  function getSemanticRole(el) {
    var explicit = el.getAttribute("role");
    if (explicit) return explicit;
    var tag = el.tagName.toLowerCase();
    if (tag === "button") return "button";
    if (tag === "a") return "link";
    if (tag === "nav") return "navigation";
    if (tag === "main") return "main";
    if (tag === "header") return "banner";
    if (tag === "footer") return "contentinfo";
    if (tag === "h1" || tag === "h2" || tag === "h3" || tag === "h4") return "heading";
    if (tag === "img") return "img";
    if (tag === "input" || tag === "textarea" || tag === "select") return "input";
    if (tag === "ul" || tag === "ol") return "list";
    if (tag === "li") return "listitem";
    return "container";
  }

  function extractInlineStyle(el) {
    var out = {};
    try {
      var style = el.style;
      for (var i = 0; i < style.length; i += 1) {
        var prop = style[i];
        if (prop) out[prop] = style.getPropertyValue(prop);
      }
    } catch (_) {}
    return out;
  }

  function extractComputedStyles(el) {
    var cs = window.getComputedStyle(el);
    return {
      width: cs.width || "",
      height: cs.height || "",
      display: cs.display || "",
      position: cs.position || "",
      marginTop: cs.marginTop || "",
      marginRight: cs.marginRight || "",
      marginBottom: cs.marginBottom || "",
      marginLeft: cs.marginLeft || "",
      paddingTop: cs.paddingTop || "",
      paddingRight: cs.paddingRight || "",
      paddingBottom: cs.paddingBottom || "",
      paddingLeft: cs.paddingLeft || "",
      flexDirection: cs.flexDirection || "",
      justifyContent: cs.justifyContent || "",
      alignItems: cs.alignItems || "",
      gap: cs.gap || "",
      gridTemplateColumns: cs.gridTemplateColumns || "",
      fontSize: cs.fontSize || "",
      fontWeight: cs.fontWeight || "",
      lineHeight: cs.lineHeight || "",
      textAlign: cs.textAlign || "",
      color: cs.color || "",
      backgroundColor: cs.backgroundColor || "",
      border: cs.border || "",
      borderRadius: cs.borderRadius || "",
      boxShadow: cs.boxShadow || "",
      opacity: cs.opacity || "",
      visibility: cs.visibility || ""
    };
  }

  function serializeSelectedElement(el) {
    if (!el || !el.isConnected || isOverlayElement(el)) return null;
    var id = ensureId(el);
    var rect = el.getBoundingClientRect();
    var locator = el.getAttribute("data-nova-source") || null;
    var parent = el.parentElement;
    var parentId = parent && parent !== document.documentElement && !isOverlayElement(parent)
      ? ensureId(parent)
      : null;
    var childIds = [];
    for (var i = 0; i < el.children.length; i += 1) {
      var child = el.children[i];
      if (child && !isOverlayElement(child) && !SKIP_TAGS[child.tagName]) {
        childIds.push(ensureId(child));
      }
    }
    var tagName = el.tagName.toLowerCase();
    var mapped = !!locator;
    var unmappedReason = mapped
      ? null
      : "Rendered without a static source marker (e.g. root mount, third-party library, or dynamically constructed DOM).";
    return {
      id: id,
      tagName: tagName,
      semanticRole: getSemanticRole(el),
      idAttr: el.id || "",
      className: typeof el.className === "string" ? el.className : "",
      textContent: (el.textContent || "").trim().slice(0, 300),
      directText: getDirectText(el).slice(0, 300),
      hasChildElements: hasChildElements(el),
      inlineStyle: extractInlineStyle(el),
      computedStyles: extractComputedStyles(el),
      rect: {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height)
      },
      sourceLocator: locator,
      parentId: parentId,
      childIds: childIds,
      mapped: mapped,
      unmappedReason: unmappedReason
    };
  }

  function buildTree() {
    var MAX_DEPTH = 16;
    var MAX_NODES = 300;
    var count = 0;

    function walk(el, depth) {
      if (!el || isOverlayElement(el) || SKIP_TAGS[el.tagName]) return null;
      if (depth > MAX_DEPTH || count >= MAX_NODES) return null;
      count += 1;
      var id = ensureId(el);
      var tagName = el.tagName.toLowerCase();
      var locator = el.getAttribute("data-nova-source") || null;
      var direct = getDirectText(el);
      var preview = direct ? direct.slice(0, 48) : "";
      var label = tagName + (el.id ? "#" + el.id : "");
      var children = [];
      for (var i = 0; i < el.children.length; i += 1) {
        if (count >= MAX_NODES) break;
        var c = walk(el.children[i], depth + 1);
        if (c) children.push(c);
      }
      return {
        id: id,
        tagName: tagName,
        semanticRole: getSemanticRole(el),
        label: label,
        textPreview: preview,
        className: typeof el.className === "string" ? el.className : "",
        sourceLocator: locator,
        mapped: !!locator,
        unmappedReason: locator ? null : "No static source marker on this DOM node.",
        depth: depth,
        children: children
      };
    }

    var root = document.getElementById("root") || document.body;
    if (!root) return [];
    var roots = [];
    for (var i = 0; i < root.children.length; i += 1) {
      var node = walk(root.children[i], 0);
      if (node) roots.push(node);
    }
    return roots;
  }

  // Non-destructive fixed overlay boxes
  var overlayRoot = null;
  var hoverBox = null;
  var selectBox = null;
  var selectLabel = null;

  function ensureOverlays() {
    if (overlayRoot && overlayRoot.isConnected) return;
    overlayRoot = document.createElement("div");
    overlayRoot.setAttribute("data-nova-overlay", "true");
    overlayRoot.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483646;";

    hoverBox = document.createElement("div");
    hoverBox.setAttribute("data-nova-overlay", "true");
    hoverBox.style.cssText = "position:fixed;display:none;pointer-events:none;border:1px dashed #38bdf8;background:rgba(56,189,248,0.08);box-sizing:border-box;border-radius:2px;";

    selectBox = document.createElement("div");
    selectBox.setAttribute("data-nova-overlay", "true");
    selectBox.style.cssText = "position:fixed;display:none;pointer-events:none;border:2px solid #6366f1;background:rgba(99,102,241,0.08);box-sizing:border-box;border-radius:2px;";

    selectLabel = document.createElement("div");
    selectLabel.setAttribute("data-nova-overlay", "true");
    selectLabel.style.cssText = "position:absolute;top:-20px;left:0;background:#4f46e5;color:#fff;font:600 10px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;padding:1px 6px;border-radius:3px;white-space:nowrap;pointer-events:none;";
    selectBox.appendChild(selectLabel);

    overlayRoot.appendChild(hoverBox);
    overlayRoot.appendChild(selectBox);
    if (document.body) {
      document.body.appendChild(overlayRoot);
    }
  }

  function positionBox(box, el) {
    if (!box) return;
    if (!el || !el.isConnected || mode !== "edit") {
      box.style.display = "none";
      return;
    }
    var r = el.getBoundingClientRect();
    box.style.display = "block";
    box.style.left = r.left + "px";
    box.style.top = r.top + "px";
    box.style.width = r.width + "px";
    box.style.height = r.height + "px";
  }

  function refreshOverlays() {
    ensureOverlays();
    positionBox(hoverBox, hoveredEl !== selectedEl ? hoveredEl : null);
    positionBox(selectBox, selectedEl);
    if (selectLabel && selectedEl && selectedEl.isConnected && mode === "edit") {
      var tag = selectedEl.tagName.toLowerCase();
      var mapped = selectedEl.getAttribute("data-nova-source");
      selectLabel.textContent = mapped ? "<" + tag + ">" : "<" + tag + "> (unmapped)";
    }
  }

  function selectElement(el, notify) {
    selectedEl = el && el.isConnected && !isOverlayElement(el) ? el : null;
    lastSelectedLocator = selectedEl ? selectedEl.getAttribute("data-nova-source") : null;
    refreshOverlays();
    if (notify) {
      postToHost({
        type: "nova:visual-selection",
        selected: serializeSelectedElement(selectedEl)
      });
    }
  }

  document.addEventListener("mousemove", function (event) {
    if (mode !== "edit") return;
    var target = event.target;
    if (!(target instanceof Element) || isOverlayElement(target)) {
      hoveredEl = null;
      refreshOverlays();
      return;
    }
    if (hoveredEl !== target) {
      hoveredEl = target;
      refreshOverlays();
    }
  }, true);

  document.addEventListener("mouseleave", function () {
    if (mode !== "edit") return;
    hoveredEl = null;
    refreshOverlays();
  });

  document.addEventListener("click", function (event) {
    if (mode !== "edit") return;
    var target = event.target;
    if (!(target instanceof Element) || isOverlayElement(target)) return;
    event.preventDefault();
    event.stopPropagation();
    selectElement(target, true);
  }, true);

  document.addEventListener("keydown", function (event) {
    if (mode !== "edit") return;
    if (event.key === "Escape") {
      selectElement(null, true);
      postToHost({ type: "nova:visual-escape" });
    }
  }, true);

  window.addEventListener("scroll", refreshOverlays, true);
  window.addEventListener("resize", refreshOverlays);

  window.addEventListener("message", function (event) {
    var data = event.data;
    if (!data || typeof data !== "object" || data.token !== TOKEN) return;

    if (data.type === "nova:visual-set-mode") {
      mode = data.mode === "edit" ? "edit" : "preview";
      if (mode !== "edit") {
        hoveredEl = null;
      }
      refreshOverlays();
      postToHost({
        type: "nova:visual-tree",
        tree: buildTree()
      });
      return;
    }

    if (data.type === "nova:visual-select-id") {
      var target = data.elementId ? idToElement.get(data.elementId) || null : null;
      selectElement(target, true);
      return;
    }

    if (data.type === "nova:visual-select-locator") {
      if (!data.locator) {
        selectElement(null, true);
        return;
      }
      var all = document.querySelectorAll("[data-nova-source]");
      var found = null;
      for (var i = 0; i < all.length; i += 1) {
        if (all[i].getAttribute("data-nova-source") === data.locator) {
          found = all[i];
          break;
        }
      }
      selectElement(found, true);
      return;
    }

    if (data.type === "nova:visual-hover-id") {
      hoveredEl = data.elementId ? idToElement.get(data.elementId) || null : null;
      refreshOverlays();
      return;
    }

    if (data.type === "nova:visual-request-tree") {
      postToHost({
        type: "nova:visual-tree",
        tree: buildTree()
      });
      return;
    }

    if (data.type === "nova:visual-set-viewport") {
      refreshOverlays();
      if (selectedEl) {
        postToHost({
          type: "nova:visual-selection",
          selected: serializeSelectedElement(selectedEl)
        });
      }
    }
  });

  function emitReady() {
    ensureOverlays();
    if (lastSelectedLocator && (!selectedEl || !selectedEl.isConnected)) {
      var matches = document.querySelectorAll("[data-nova-source]");
      for (var i = 0; i < matches.length; i += 1) {
        if (matches[i].getAttribute("data-nova-source") === lastSelectedLocator) {
          selectedEl = matches[i];
          break;
        }
      }
    }
    postToHost({
      type: "nova:visual-ready",
      tree: buildTree(),
      selected: serializeSelectedElement(selectedEl)
    });
  }

  if (document.readyState === "complete" || document.readyState === "interactive") {
    setTimeout(emitReady, 80);
  } else {
    window.addEventListener("DOMContentLoaded", function () {
      setTimeout(emitReady, 80);
    });
  }
})();
</script>
`;
}
