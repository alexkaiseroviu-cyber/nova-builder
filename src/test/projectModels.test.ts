import { describe, expect, it } from "vitest";
import {
  ValidationError,
  inferLanguageFromPath,
  toPackageSlug,
  validateFilePath,
  validateProjectDescription,
  validateProjectName,
} from "../core/projects/models";
import { PROJECT_TEMPLATES, getProjectTemplate } from "../core/projects/templates";

describe("Project models & validation", () => {
  it("validates and trims project names", () => {
    expect(validateProjectName("  Nova Studio  ")).toBe("Nova Studio");
    expect(() => validateProjectName("   ")).toThrow(ValidationError);
    expect(() => validateProjectName("a".repeat(81))).toThrow(ValidationError);
  });

  it("validates project descriptions", () => {
    expect(validateProjectDescription("  Demo app ")).toBe("Demo app");
    expect(validateProjectDescription(undefined)).toBe("");
    expect(() => validateProjectDescription("x".repeat(301))).toThrow(
      ValidationError
    );
  });

  it("validates file paths and rejects directory traversal", () => {
    expect(validateFilePath("/src/App.tsx")).toBe("src/App.tsx");
    expect(validateFilePath("src/utils/math.ts")).toBe("src/utils/math.ts");
    expect(() => validateFilePath("")).toThrow(ValidationError);
    expect(() => validateFilePath("src/")).toThrow(ValidationError);
    expect(() => validateFilePath("../secrets.env")).toThrow(ValidationError);
    expect(() => validateFilePath("src//bad.ts")).toThrow(ValidationError);
    expect(() => validateFilePath("src/bad name.ts")).toThrow(ValidationError);
  });

  it("infers languages and package slugs accurately", () => {
    expect(inferLanguageFromPath("src/App.tsx")).toBe("tsx");
    expect(inferLanguageFromPath("src/index.ts")).toBe("typescript");
    expect(inferLanguageFromPath("package.json")).toBe("json");
    expect(inferLanguageFromPath("README.md")).toBe("markdown");
    expect(inferLanguageFromPath("notes.unknown")).toBe("plaintext");
    expect(toPackageSlug("My Cool App!")).toBe("my-cool-app");
    expect(toPackageSlug("!!!")).toBe("nova-app");
  });

  it("provides starter templates with real files", () => {
    expect(PROJECT_TEMPLATES.length).toBe(4);
    const reactTemplate = getProjectTemplate("react-web");
    const files = reactTemplate.createStarterFiles(
      "Starter App",
      "2026-12-18T00:00:00.000Z"
    );
    expect(files.some((f) => f.path === "package.json")).toBe(true);
    expect(files.some((f) => f.path === "src/App.tsx")).toBe(true);
  });
});
