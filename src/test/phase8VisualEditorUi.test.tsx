import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { VisualEditorPanel } from "../components/visual-editor/VisualEditorPanel";
import {
  createIdleRuntimeStatus,
  type RuntimeCompatibilityReport,
  type RuntimeStatusSnapshot,
} from "../core/runtime/contracts";
import type {
  SelectedVisualElement,
  VisualTreeNode,
} from "../core/visual-editor/contracts";

const SAMPLE_FILE_CONTENT = [
  "export function App() {",
  "  return (",
  '    <main className="p-4">',
  "      <h1>Hello Visual</h1>",
  "    </main>",
  "  );",
  "}",
].join("\n");

const MOCK_STATUS: RuntimeStatusSnapshot = {
  ...createIdleRuntimeStatus("proj-ui-1"),
  state: "running",
  adapterId: "vite-react",
  mode: "frontend",
  port: 4179,
  previewUrl: "http://127.0.0.1:4179",
  previewToken: "tok-ui-test",
  pid: 9999,
  startedAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

const MOCK_COMPAT: RuntimeCompatibilityReport = {
  supported: true,
  adapterId: "vite-react",
  framework: "Vite React",
  entryPoint: "src/main.tsx",
  hasFrontend: true,
  hasBackend: false,
  hasDatabase: false,
  issues: [],
  warnings: [],
  requiresInstall: false,
};

const MOCK_TREE: VisualTreeNode[] = [
  {
    id: "nv-1",
    tagName: "main",
    semanticRole: "main",
    label: "main",
    textPreview: "",
    className: "p-4",
    sourceLocator: "src/App.tsx:3:5",
    mapped: true,
    unmappedReason: null,
    depth: 0,
    children: [
      {
        id: "nv-2",
        tagName: "h1",
        semanticRole: "heading",
        label: "h1",
        textPreview: "Hello Visual",
        className: "",
        sourceLocator: "src/App.tsx:4:7",
        mapped: true,
        unmappedReason: null,
        depth: 1,
        children: [],
      },
      {
        id: "nv-3",
        tagName: "div",
        semanticRole: "container",
        label: "div",
        textPreview: "Portal widget",
        className: "",
        sourceLocator: null,
        mapped: false,
        unmappedReason: "Dynamically generated third-party widget.",
        depth: 1,
        children: [],
      },
    ],
  },
];

const MOCK_SELECTED_H1: SelectedVisualElement = {
  id: "nv-2",
  tagName: "h1",
  semanticRole: "heading",
  idAttr: "",
  className: "",
  textContent: "Hello Visual",
  directText: "Hello Visual",
  hasChildElements: false,
  inlineStyle: {},
  computedStyles: {
    width: "320px",
    height: "40px",
    display: "block",
    position: "static",
    marginTop: "0px",
    marginRight: "0px",
    marginBottom: "0px",
    marginLeft: "0px",
    paddingTop: "0px",
    paddingRight: "0px",
    paddingBottom: "0px",
    paddingLeft: "0px",
    flexDirection: "row",
    justifyContent: "normal",
    alignItems: "normal",
    gap: "normal",
    gridTemplateColumns: "none",
    fontSize: "24px",
    fontWeight: "700",
    lineHeight: "32px",
    textAlign: "left",
    color: "rgb(15, 23, 42)",
    backgroundColor: "rgba(0, 0, 0, 0)",
    border: "0px none",
    borderRadius: "0px",
    boxShadow: "none",
    opacity: "1",
    visibility: "visible",
  },
  rect: { x: 10, y: 10, width: 320, height: 40 },
  sourceLocator: "src/App.tsx:4:7",
  parentId: "nv-1",
  childIds: [],
  mapped: true,
  unmappedReason: null,
};

describe("Phase 8 — Visual Editor Workspace UI Integration", () => {
  it("synchronizes tree, inspector, text source edit, undo, and responsive tablet viewport", async () => {
    let currentFiles = [{ path: "src/App.tsx", content: SAMPLE_FILE_CONTENT }];
    const onApplyFileChange = vi.fn(async (filePath: string, nextContent: string) => {
      currentFiles = currentFiles.map((f) =>
        f.path === filePath ? { ...f, content: nextContent } : f
      );
    });
    const onJumpToSource = vi.fn();
    const onViewportChange = vi.fn();

    const { rerender } = render(
      <VisualEditorPanel
        projectId="proj-ui-1"
        files={currentFiles}
        status={MOCK_STATUS}
        compatibility={MOCK_COMPAT}
        gatewayReachable
        viewport="tablet"
        isBusy={false}
        errorDiagnostics={[]}
        onViewportChange={onViewportChange}
        onStart={vi.fn()}
        onStop={vi.fn()}
        onRestart={vi.fn()}
        onBrowserDiagnostic={vi.fn()}
        onApplyFileChange={onApplyFileChange}
        onJumpToSource={onJumpToSource}
        onOpenDiffViewer={vi.fn()}
      />
    );

    // Tablet viewport badge & Tablet button rendered
    expect(screen.getByText("Tablet (768px)")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Tablet/i })).toBeInTheDocument();

    // Simulate authenticated preview iframe ready + selection message
    fireEvent(
      window,
      new MessageEvent("message", {
        origin: "http://127.0.0.1:4179",
        data: {
          type: "nova:visual-ready",
          token: "tok-ui-test",
          tree: MOCK_TREE,
          selected: MOCK_SELECTED_H1,
        },
      })
    );

    await waitFor(() => {
      expect(screen.getByText("src/App.tsx:4:7")).toBeInTheDocument();
    });

    // Jump to code button calls onJumpToSource with exact file & line
    fireEvent.click(screen.getByRole("button", { name: /Jump to Code/i }));
    expect(onJumpToSource).toHaveBeenCalledWith("src/App.tsx", 4);

    // Edit text in Inspector and apply
    const textArea = screen.getByLabelText("Element text content");
    fireEvent.change(textArea, { target: { value: "Edited Heading" } });
    fireEvent.click(screen.getByRole("button", { name: "Update Text" }));

    await waitFor(() => {
      expect(onApplyFileChange).toHaveBeenCalledTimes(1);
    });
    expect(onApplyFileChange.mock.calls[0]?.[0]).toBe("src/App.tsx");
    expect(onApplyFileChange.mock.calls[0]?.[1]).toContain("<h1>Edited Heading</h1>");

    // Re-render with updated file snapshot, then click Undo
    rerender(
      <VisualEditorPanel
        projectId="proj-ui-1"
        files={currentFiles}
        status={MOCK_STATUS}
        compatibility={MOCK_COMPAT}
        gatewayReachable
        viewport="tablet"
        isBusy={false}
        errorDiagnostics={[]}
        onViewportChange={onViewportChange}
        onStart={vi.fn()}
        onStop={vi.fn()}
        onRestart={vi.fn()}
        onBrowserDiagnostic={vi.fn()}
        onApplyFileChange={onApplyFileChange}
        onJumpToSource={onJumpToSource}
        onOpenDiffViewer={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Undo visual edit" }));
    await waitFor(() => {
      expect(onApplyFileChange).toHaveBeenCalledTimes(2);
    });
    expect(onApplyFileChange.mock.calls[1]?.[1]).toBe(SAMPLE_FILE_CONTENT);

    // Switch to Tree tab and verify search + unmapped badge
    fireEvent.click(screen.getByRole("button", { name: /Tree \(1\)/i }));
    expect(screen.getByText("unmapped")).toBeInTheDocument();
    const filterInput = screen.getByLabelText("Filter component tree");
    fireEvent.change(filterInput, { target: { value: "Portal" } });
    expect(screen.getByText(/Portal widget/)).toBeInTheDocument();

    // Selecting an unmapped element disables unsafe mutations and explains why
    fireEvent(
      window,
      new MessageEvent("message", {
        origin: "http://127.0.0.1:4179",
        data: {
          type: "nova:visual-selection",
          token: "tok-ui-test",
          selected: {
            ...MOCK_SELECTED_H1,
            id: "nv-3",
            tagName: "div",
            sourceLocator: null,
            mapped: false,
            unmappedReason: "Dynamically generated third-party widget.",
          },
        },
      })
    );
    fireEvent.click(screen.getByRole("button", { name: /Inspector/i }));
    await waitFor(() => {
      expect(screen.getByText("Element Not Editable Visually")).toBeInTheDocument();
    });
  });
});
