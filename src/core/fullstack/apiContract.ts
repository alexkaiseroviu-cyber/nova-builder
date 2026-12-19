import type {
  ApiRouteDescriptor,
  RuntimeFileInput,
} from "../runtime/contracts.js";

const VALID_METHODS = new Set<ApiRouteDescriptor["method"]>([
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
  "HEAD",
]);

function normalizeRoutePath(rawPath: string): string {
  const cleaned = rawPath.trim();
  if (!cleaned.startsWith("/")) return `/${cleaned}`;
  return cleaned;
}

/**
 * Discovers REST endpoints declared in backend TypeScript/JavaScript source files.
 * Supports:
 *   - router.get("/api/...", ...) / app.post("/api/...", ...)
 *   - method === "GET" && pathname === "/api/..."
 *   - { method: "POST", path: "/api/..." }
 */
export function discoverApiRoutes(
  files: readonly RuntimeFileInput[]
): ApiRouteDescriptor[] {
  const routes: ApiRouteDescriptor[] = [];
  const seen = new Set<string>();

  const backendFiles = files.filter(
    (f) =>
      (f.path.startsWith("backend/") ||
        f.path.startsWith("src/server/") ||
        f.path.startsWith("server/")) &&
      /\.(ts|js|mjs)$/.test(f.path)
  );

  for (const file of backendFiles) {
    const content = file.content;

    // Pattern 1: app.get('/api/...') or router.post("/api/...")
    const callRegex =
      /\b(?:app|router|api)\.(get|post|put|patch|delete)\s*\(\s*["'`](\/[^"'`\s]+)["'`]/gi;
    let match: RegExpExecArray | null;
    while ((match = callRegex.exec(content)) !== null) {
      const method = (match[1] ?? "").toUpperCase() as ApiRouteDescriptor["method"];
      const routePath = normalizeRoutePath(match[2] ?? "");
      if (VALID_METHODS.has(method)) {
        const key = `${method} ${routePath}`;
        if (!seen.has(key)) {
          seen.add(key);
          const snippet = content.slice(match.index, match.index + 160);
          routes.push({
            method,
            path: routePath,
            requiresAuth: /requireAuth|authMiddleware|authenticate/i.test(snippet),
            sourceFile: file.path,
          });
        }
      }
    }

    // Pattern 2: method === "GET" && pathname === "/api/..." (or startsWith)
    const condRegex =
      /method\s*===\s*["'](GET|POST|PUT|PATCH|DELETE)["']\s*&&\s*(?:url\.pathname|pathname)\s*(?:===|\.startsWith\()\s*["'](\/[^"'\s]+)["']/g;
    while ((match = condRegex.exec(content)) !== null) {
      const method = (match[1] ?? "").toUpperCase() as ApiRouteDescriptor["method"];
      const routePath = normalizeRoutePath(match[2] ?? "");
      const key = `${method} ${routePath}`;
      if (VALID_METHODS.has(method) && !seen.has(key)) {
        seen.add(key);
        const snippet = content.slice(match.index, match.index + 240);
        routes.push({
          method,
          path: routePath,
          requiresAuth: /requireAuth|getSessionUser|authenticate/i.test(snippet),
          sourceFile: file.path,
        });
      }
    }

    // Pattern 3: route descriptor objects: { method: "GET", path: "/api/..." }
    const objRegex =
      /method\s*:\s*["'](GET|POST|PUT|PATCH|DELETE)["'][^}]{0,120}?path\s*:\s*["'](\/[^"'\s]+)["']/g;
    while ((match = objRegex.exec(content)) !== null) {
      const method = (match[1] ?? "").toUpperCase() as ApiRouteDescriptor["method"];
      const routePath = normalizeRoutePath(match[2] ?? "");
      const key = `${method} ${routePath}`;
      if (VALID_METHODS.has(method) && !seen.has(key)) {
        seen.add(key);
        const snippet = content.slice(match.index, match.index + 200);
        routes.push({
          method,
          path: routePath,
          requiresAuth: /requiresAuth\s*:\s*true|requireAuth/i.test(snippet),
          sourceFile: file.path,
        });
      }
    }
  }

  return routes.sort((a, b) =>
    a.path === b.path
      ? a.method.localeCompare(b.method)
      : a.path.localeCompare(b.path)
  );
}

/**
 * Generates a lightweight OpenAPI 3.1 document from discovered routes
 * without requiring any external OpenAPI packages.
 */
export function buildOpenApiDocument(
  projectName: string,
  routes: readonly ApiRouteDescriptor[]
): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};

  for (const route of routes) {
    const openApiPath = route.path.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
    const methodLower = route.method.toLowerCase();
    const pathEntry = paths[openApiPath] ?? {};

    const paramMatches = [...route.path.matchAll(/:([A-Za-z0-9_]+)/g)];
    const parameters = paramMatches.map((m) => ({
      name: m[1],
      in: "path",
      required: true,
      schema: { type: "string" },
    }));

    pathEntry[methodLower] = {
      summary: route.description ?? `${route.method} ${route.path}`,
      ...(parameters.length > 0 ? { parameters } : {}),
      ...(route.requiresAuth ? { security: [{ bearerAuth: [] }] } : {}),
      responses: {
        "200": { description: "Successful response" },
        ...(route.requiresAuth
          ? { "401": { description: "Authentication required" } }
          : {}),
        "400": { description: "Validation error" },
      },
    };
    paths[openApiPath] = pathEntry;
  }

  return {
    openapi: "3.1.0",
    info: {
      title: `${projectName} API`,
      version: "0.1.0",
    },
    servers: [{ url: "/api", description: "Local full-stack preview proxy" }],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
        },
      },
    },
    paths,
  };
}
