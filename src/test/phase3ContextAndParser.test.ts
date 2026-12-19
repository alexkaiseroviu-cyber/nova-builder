import { describe, expect, it } from "vitest";
import { buildGenerationContext } from "../core/generation/contextBuilder";
import { GenerationParseError } from "../core/generation/models";
import { parseGenerationResponse } from "../core/generation/responseParser";
import type { Project } from "../core/projects/models";

function makeSampleProject(fileCount = 3): Project {
  const now = "2026-12-18T00:00:00.000Z";
  const files = [
    { path: "package.json", content: '{"name":"demo"}', language: "json", updatedAt: now },
    { path: "src/App.tsx", content: "export function App() { return <div />; }", language: "tsx", updatedAt: now },
    { path: "src/extra.ts", content: "export const EXTRA = 1;", language: "typescript", updatedAt: now },
  ];
  for (let i = 3; i < fileCount; i += 1) {
    files.push({
      path: `src/file${i}.ts`,
      content: "x".repeat(500),
      language: "typescript",
      updatedAt: now,
    });
  }
  return {
    id: "proj-1",
    name: "Demo Studio",
    description: "Test project",
    createdAt: now,
    updatedAt: now,
    metadata: {
      templateId: "react-web",
      framework: "React + TypeScript",
      schemaVersion: 1,
      tags: ["react"],
    },
    files,
  };
}

describe("Phase 3 Context Builder", () => {
  it("prioritizes the active file and enforces character/file budgets", () => {
    const project = makeSampleProject(10);
    const built = buildGenerationContext(project, "Add a header", {
      activeFilePath: "src/extra.ts",
      maxFilesIncluded: 3,
      maxTotalChars: 2000,
    });

    expect(built.messages).toHaveLength(2);
    expect(built.messages[0]?.role).toBe("system");
    expect(built.includedFiles[0]).toBe("src/extra.ts");
    expect(built.includedFiles.length).toBeLessThanOrEqual(3);
    expect(built.omittedFiles.length).toBeGreaterThan(0);
    expect(built.messages[1]?.content).toContain("Add a header");
  });
});

describe("Phase 3 Untrusted Response Parser", () => {
  const existing = new Set(["package.json", "src/App.tsx", "src/extra.ts"]);

  it("parses raw JSON and fenced markdown JSON plans cleanly", () => {
    const raw = JSON.stringify({
      summary: "Add Counter component",
      architectureNotes: ["Keep Counter stateless"],
      operations: [
        {
          action: "create",
          path: "src/Counter.tsx",
          content: "export function Counter() { return <button>0</button>; }",
          rationale: "New counter component",
        },
        {
          action: "update",
          path: "src/App.tsx",
          content: 'import { Counter } from "./Counter"; export function App() { return <Counter />; }',
        },
        {
          action: "delete",
          path: "src/extra.ts",
        },
      ],
    });

    const parsedRaw = parseGenerationResponse(raw, { existingPaths: existing });
    expect(parsedRaw.operations).toHaveLength(3);
    expect(parsedRaw.summary).toBe("Add Counter component");

    const fenced = "Here is the plan:\n\x60\x60\x60json\n" + raw + "\n\x60\x60\x60";
    const parsedFenced = parseGenerationResponse(fenced, { existingPaths: existing });
    expect(parsedFenced.operations).toHaveLength(3);
  });

  it("rejects malformed JSON, path traversal, absolute paths, null bytes, duplicates, missing content, and oversized batches", () => {
    expect(() => parseGenerationResponse("not json at all")).toThrow(
      GenerationParseError
    );

    const traversal = JSON.stringify({
      summary: "Bad",
      operations: [{ action: "create", path: "../etc/passwd", content: "x" }],
    });
    expect(() => parseGenerationResponse(traversal)).toThrow(GenerationParseError);

    const absolute = JSON.stringify({
      summary: "Bad",
      operations: [{ action: "create", path: "/etc/passwd", content: "x" }],
    });
    expect(() => parseGenerationResponse(absolute)).toThrow(/Absolute file path/i);

    const nullByte = JSON.stringify({
      summary: "Bad",
      operations: [{ action: "create", path: "src/a\0.ts", content: "x" }],
    });
    expect(() => parseGenerationResponse(nullByte)).toThrow(/null byte/i);

    const duplicate = JSON.stringify({
      summary: "Dup",
      operations: [
        { action: "create", path: "src/a.ts", content: "1" },
        { action: "create", path: "src/a.ts", content: "2" },
      ],
    });
    expect(() => parseGenerationResponse(duplicate)).toThrow(/Duplicate operation/i);

    const missingContent = JSON.stringify({
      summary: "Missing",
      operations: [{ action: "create", path: "src/a.ts" }],
    });
    expect(() => parseGenerationResponse(missingContent)).toThrow(/requires string "content"/i);

    const deleteMissing = JSON.stringify({
      summary: "Del",
      operations: [{ action: "delete", path: "src/does-not-exist.ts" }],
    });
    expect(() =>
      parseGenerationResponse(deleteMissing, { existingPaths: existing })
    ).toThrow(/Cannot "delete"/i);

    const oversized = JSON.stringify({
      summary: "Too many",
      operations: Array.from({ length: 5 }, (_, i) => ({
        action: "create",
        path: `src/f${i}.ts`,
        content: "ok",
      })),
    });
    expect(() =>
      parseGenerationResponse(oversized, { maxOperations: 3 })
    ).toThrow(/exceeding the safety limit/i);
  });
});
