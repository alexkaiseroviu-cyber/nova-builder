import {
  type ProjectFile,
  type ProjectTemplate,
  type ProjectTemplateId,
  toPackageSlug,
} from "./models";

export const PROJECT_TEMPLATES: readonly ProjectTemplate[] = [
  {
    id: "react-web",
    name: "React Web App",
    framework: "React + TypeScript",
    description:
      "Modern browser application with React, TypeScript, and a clean component entry point.",
    tags: ["react", "typescript", "frontend"],
    createStarterFiles: (projectName, timestamp): ProjectFile[] => {
      const slug = toPackageSlug(projectName);
      return [
        {
          path: "package.json",
          language: "json",
          updatedAt: timestamp,
          content: JSON.stringify(
            {
              name: slug,
              version: "0.1.0",
              private: true,
              type: "module",
              scripts: {
                dev: "vite",
                build: "tsc && vite build",
              },
              dependencies: {
                react: "^19.0.0",
                "react-dom": "^19.0.0",
              },
            },
            null,
            2
          ),
        },
        {
          path: "index.html",
          language: "html",
          updatedAt: timestamp,
          content: `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${projectName}</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
`,
        },
        {
          path: "src/main.tsx",
          language: "tsx",
          updatedAt: timestamp,
          content: `import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
`,
        },
        {
          path: "src/App.tsx",
          language: "tsx",
          updatedAt: timestamp,
          content: `export function App() {
  return (
    <main style={{ fontFamily: "system-ui, sans-serif", padding: "2rem" }}>
      <h1>${projectName}</h1>
      <p>Created in NOVA BUILDER. Edit src/App.tsx to start building.</p>
    </main>
  );
}
`,
        },
        {
          path: "README.md",
          language: "markdown",
          updatedAt: timestamp,
          content: `# ${projectName}

Starter React + TypeScript project scaffolded by NOVA BUILDER.
`,
        },
      ];
    },
  },
  {
    id: "blank-ts",
    name: "Blank TypeScript App",
    framework: "TypeScript",
    description:
      "Minimal strict TypeScript starter with zero UI framework lock-in.",
    tags: ["typescript", "minimal"],
    createStarterFiles: (projectName, timestamp): ProjectFile[] => {
      const slug = toPackageSlug(projectName);
      return [
        {
          path: "package.json",
          language: "json",
          updatedAt: timestamp,
          content: JSON.stringify(
            {
              name: slug,
              version: "0.1.0",
              private: true,
              type: "module",
              scripts: {
                start: "tsx src/index.ts",
                typecheck: "tsc --noEmit",
              },
            },
            null,
            2
          ),
        },
        {
          path: "src/index.ts",
          language: "typescript",
          updatedAt: timestamp,
          content: `export function greet(target: string): string {
  return \`Hello from ${projectName}, \${target}!\`;
}

console.log(greet("NOVA BUILDER"));
`,
        },
        {
          path: "README.md",
          language: "markdown",
          updatedAt: timestamp,
          content: `# ${projectName}

Minimal TypeScript application scaffolded by NOVA BUILDER.
`,
        },
      ];
    },
  },
  {
    id: "fullstack-api",
    name: "Full-Stack API Starter",
    framework: "TypeScript + HTTP API",
    description:
      "Structured client and API route layout ready for full-stack generation in later phases.",
    tags: ["fullstack", "api", "typescript"],
    createStarterFiles: (projectName, timestamp): ProjectFile[] => {
      const slug = toPackageSlug(projectName);
      return [
        {
          path: "package.json",
          language: "json",
          updatedAt: timestamp,
          content: JSON.stringify(
            {
              name: slug,
              version: "0.1.0",
              private: true,
              type: "module",
              scripts: {
                dev: "node --watch src/server/index.ts",
              },
            },
            null,
            2
          ),
        },
        {
          path: "src/server/index.ts",
          language: "typescript",
          updatedAt: timestamp,
          content: `export interface HealthResponse {
  service: string;
  status: "ok";
  timestamp: string;
}

export function getHealth(): HealthResponse {
  return {
    service: "${projectName}",
    status: "ok",
    timestamp: new Date().toISOString(),
  };
}
`,
        },
        {
          path: "src/shared/types.ts",
          language: "typescript",
          updatedAt: timestamp,
          content: `export interface ApiResult<T> {
  data: T;
  requestId: string;
}
`,
        },
        {
          path: "README.md",
          language: "markdown",
          updatedAt: timestamp,
          content: `# ${projectName}

Full-stack TypeScript API starter scaffolded by NOVA BUILDER.
`,
        },
      ];
    },
  },
];

export function getProjectTemplate(id: ProjectTemplateId): ProjectTemplate {
  const match = PROJECT_TEMPLATES.find((template) => template.id === id);
  if (!match) {
    throw new Error(`Unknown project template "${id}".`);
  }
  return match;
}
