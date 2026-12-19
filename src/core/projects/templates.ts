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
    name: "Node.js API Starter",
    framework: "Node.js + TypeScript HTTP API",
    description:
      "Runnable Node.js + TypeScript HTTP API server with /api/health, JSON validation, structured logging, and shared types.",
    tags: ["backend", "api", "typescript", "node"],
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
          path: ".env.example",
          language: "plaintext",
          updatedAt: timestamp,
          content: [
            "# Backend service port (auto-assigned in NOVA local runtime)",
            "PORT=4000",
            "# Service display name",
            `APP_SERVICE_NAME=${projectName}`,
          ].join("\n") + "\n",
        },
        {
          path: "src/shared/types.ts",
          language: "typescript",
          updatedAt: timestamp,
          content: [
            "export interface HealthResponse {",
            "  service: string;",
            '  status: "ok";',
            "  timestamp: string;",
            "}",
            "",
            "export interface ItemRecord {",
            "  id: string;",
            "  title: string;",
            "  createdAt: string;",
            "}",
            "",
            "export interface ApiResult<T> {",
            "  data: T;",
            "  requestId: string;",
            "}",
            "",
          ].join("\n"),
        },
        {
          path: "src/server/index.ts",
          language: "typescript",
          updatedAt: timestamp,
          content: "import { createServer, type IncomingMessage, type ServerResponse } from \"node:http\";\nimport { randomUUID } from \"node:crypto\";\nimport type { HealthResponse, ItemRecord } from \"../shared/types.js\";\n\nconst SERVICE_NAME = process.env.APP_SERVICE_NAME || __PROJECT_NAME__;\nconst HOST = process.env.HOST || \"127.0.0.1\";\nconst PORT = Number(process.env.PORT || \"4000\");\n\nconst items: ItemRecord[] = [\n  { id: \"item-1\", title: \"Verify /api/health endpoint\", createdAt: new Date().toISOString() },\n];\n\nexport function getHealth(): HealthResponse {\n  return {\n    service: SERVICE_NAME,\n    status: \"ok\",\n    timestamp: new Date().toISOString(),\n  };\n}\n\nfunction sendJson(res: ServerResponse, status: number, payload: unknown, requestId: string): void {\n  res.writeHead(status, {\n    \"Content-Type\": \"application/json; charset=utf-8\",\n    \"X-Request-Id\": requestId,\n  });\n  res.end(JSON.stringify(payload));\n}\n\nasync function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {\n  const chunks: Buffer[] = [];\n  let total = 0;\n  for await (const chunk of req) {\n    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);\n    total += buf.length;\n    if (total > 256 * 1024) throw new Error(\"Request body exceeds 256 KB limit.\");\n    chunks.push(buf);\n  }\n  const raw = Buffer.concat(chunks).toString(\"utf8\").trim();\n  if (!raw) return {};\n  const parsed = JSON.parse(raw) as unknown;\n  if (!parsed || typeof parsed !== \"object\" || Array.isArray(parsed)) {\n    throw new Error(\"JSON body must be an object.\");\n  }\n  return parsed as Record<string, unknown>;\n}\n\nconst server = createServer(async (req, res) => {\n  const requestId = (req.headers[\"x-correlation-id\"] as string) || randomUUID();\n  const url = new URL(req.url || \"/\", \"http://127.0.0.1\");\n  const method = req.method || \"GET\";\n  const pathname = url.pathname;\n\n  try {\n    if (method === \"GET\" && pathname === \"/api/health\") {\n      sendJson(res, 200, { data: getHealth(), requestId }, requestId);\n      return;\n    }\n    if (method === \"GET\" && pathname === \"/api/items\") {\n      sendJson(res, 200, { data: items, requestId }, requestId);\n      return;\n    }\n    if (method === \"POST\" && pathname === \"/api/items\") {\n      const body = await readJsonBody(req);\n      const title = typeof body.title === \"string\" ? body.title.trim() : \"\";\n      if (!title || title.length > 140) {\n        sendJson(res, 400, { error: \"title is required (1-140 chars).\", requestId }, requestId);\n        return;\n      }\n      const created: ItemRecord = {\n        id: \"item-\" + randomUUID().slice(0, 8),\n        title,\n        createdAt: new Date().toISOString(),\n      };\n      items.unshift(created);\n      sendJson(res, 201, { data: created, requestId }, requestId);\n      return;\n    }\n    sendJson(res, 404, { error: \"Route not found: \" + method + \" \" + pathname, requestId }, requestId);\n  } catch (err) {\n    const message = err instanceof Error ? err.message : \"Internal server error\";\n    console.error(\"[API ERROR] \" + method + \" \" + pathname + \" (\" + requestId + \"): \" + message);\n    sendJson(res, 500, { error: message, requestId }, requestId);\n  }\n});\n\nserver.listen(PORT, HOST, () => {\n  const addr = server.address();\n  const boundPort = typeof addr === \"object\" && addr ? addr.port : PORT;\n  console.log(\"[\" + SERVICE_NAME + \"] listening on http://\" + HOST + \":\" + boundPort);\n});\n".replace("__PROJECT_NAME__", JSON.stringify(projectName)),
        },
        {
          path: "README.md",
          language: "markdown",
          updatedAt: timestamp,
          content: `# ${projectName}\n\nRunnable Node.js + TypeScript HTTP API starter scaffolded by NOVA BUILDER.\n`,
        },
      ];
    },
  },
  {
    id: "fullstack-app",
    name: "Full-Stack React + Node + SQLite",
    framework: "React + Node.js + SQLite + Auth",
    description:
      "Complete full-stack app with React frontend, Node.js/TypeScript API backend, SQLite migrations, and scrypt-based auth scaffolding.",
    tags: ["fullstack", "react", "node", "sqlite", "auth"],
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
                dev: "echo 'Run via NOVA BUILDER Full-Stack Runtime'",
              },
              dependencies: {
                react: "^19.1.0",
                "react-dom": "^19.1.0",
              },
            },
            null,
            2
          ),
        },
        {
          path: ".env.example",
          language: "plaintext",
          updatedAt: timestamp,
          content: [
            "# Public frontend title (safe to expose to browser)",
            `VITE_APP_TITLE=${projectName}`,
            "# Backend-private session signing secret (auto-generated per local runtime if omitted)",
            "SESSION_SECRET=change-me-in-local-runtime",
            "# Local SQLite database path (auto-assigned inside isolated workspace if omitted)",
            "DATABASE_PATH=.nova-data/app.sqlite",
            "# Max login attempts per minute per IP",
            "AUTH_RATE_LIMIT_MAX=20",
          ].join("\n") + "\n",
        },
        {
          path: "shared/types/index.ts",
          language: "typescript",
          updatedAt: timestamp,
          content: [
            "export interface UserIdentity {",
            "  id: string;",
            "  email: string;",
            "  name: string;",
            "  createdAt: string;",
            "}",
            "",
            "export interface TaskItem {",
            "  id: string;",
            "  userId: string;",
            "  title: string;",
            "  completed: boolean;",
            "  createdAt: string;",
            "}",
            "",
            "export interface HealthPayload {",
            '  status: "ok";',
            "  service: string;",
            '  database: "connected";',
            "  timestamp: string;",
            "}",
            "",
          ].join("\n"),
        },
        {
          path: "database/migrations/001_init.sql",
          language: "sql",
          updatedAt: timestamp,
          content: "-- Initial full-stack schema: users, sessions, and tasks\nCREATE TABLE IF NOT EXISTS users (\n  id TEXT PRIMARY KEY,\n  email TEXT NOT NULL UNIQUE,\n  name TEXT NOT NULL,\n  password_hash TEXT NOT NULL,\n  created_at TEXT NOT NULL\n);\n\nCREATE TABLE IF NOT EXISTS sessions (\n  id TEXT PRIMARY KEY,\n  user_id TEXT NOT NULL,\n  token_hash TEXT NOT NULL UNIQUE,\n  expires_at TEXT NOT NULL,\n  created_at TEXT NOT NULL,\n  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE\n);\n\nCREATE TABLE IF NOT EXISTS tasks (\n  id TEXT PRIMARY KEY,\n  user_id TEXT NOT NULL,\n  title TEXT NOT NULL,\n  completed INTEGER NOT NULL DEFAULT 0,\n  created_at TEXT NOT NULL,\n  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE\n);\n\nCREATE INDEX IF NOT EXISTS idx_tasks_user_id ON tasks(user_id);\nCREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);\n\n-- @down\nDROP INDEX IF EXISTS idx_sessions_user_id;\nDROP INDEX IF EXISTS idx_tasks_user_id;\nDROP TABLE IF EXISTS tasks;\nDROP TABLE IF EXISTS sessions;\nDROP TABLE IF EXISTS users;\n",
        },
        {
          path: "backend/src/services/db.ts",
          language: "typescript",
          updatedAt: timestamp,
          content: "import { mkdirSync, readdirSync, readFileSync, existsSync } from \"node:fs\";\nimport path from \"node:path\";\nimport { DatabaseSync } from \"node:sqlite\";\n\nlet dbInstance: DatabaseSync | null = null;\n\nexport function getDatabase(): DatabaseSync {\n  if (dbInstance) return dbInstance;\n  const dbPath =\n    process.env.DATABASE_PATH ||\n    path.resolve(process.cwd(), \".nova-data\", \"app.sqlite\");\n  mkdirSync(path.dirname(dbPath), { recursive: true });\n  const db = new DatabaseSync(dbPath);\n  db.exec(\"PRAGMA foreign_keys = ON;\");\n  db.exec(\"PRAGMA journal_mode = WAL;\");\n  runMigrations(db);\n  dbInstance = db;\n  return db;\n}\n\nfunction runMigrations(db: DatabaseSync): void {\n  db.exec([\n    \"CREATE TABLE IF NOT EXISTS _nova_migrations (\",\n    \"  id TEXT PRIMARY KEY,\",\n    \"  name TEXT NOT NULL,\",\n    \"  checksum TEXT NOT NULL,\",\n    \"  applied_at TEXT NOT NULL,\",\n    \"  has_down_sql INTEGER NOT NULL DEFAULT 0\",\n    \");\",\n  ].join(\"\\n\"));\n\n  const migrationsDir = path.resolve(process.cwd(), \"database\", \"migrations\");\n  if (!existsSync(migrationsDir)) return;\n\n  const files = readdirSync(migrationsDir).filter((f) => f.endsWith(\".sql\")).sort();\n  const existing = new Set<string>(\n    (db.prepare(\"SELECT id FROM _nova_migrations\").all() as Array<{ id: string }>).map((r) => r.id)\n  );\n\n  for (const file of files) {\n    const id = file.replace(/\\.sql$/i, \"\");\n    if (existing.has(id)) continue;\n    const raw = readFileSync(path.join(migrationsDir, file), \"utf8\");\n    const downMatch = raw.match(/^\\s*--\\s*@down\\b.*$/im);\n    const upSql = downMatch && downMatch.index !== undefined ? raw.slice(0, downMatch.index).trim() : raw.trim();\n    db.exec(\"BEGIN\");\n    try {\n      db.exec(upSql);\n      db.prepare(\"INSERT INTO _nova_migrations (id, name, checksum, applied_at, has_down_sql) VALUES (?, ?, ?, ?, ?)\")\n        .run(id, file, String(upSql.length), new Date().toISOString(), downMatch ? 1 : 0);\n      db.exec(\"COMMIT\");\n    } catch (err) {\n      db.exec(\"ROLLBACK\");\n      throw err;\n    }\n  }\n}\n",
        },
        {
          path: "backend/src/middleware/auth.ts",
          language: "typescript",
          updatedAt: timestamp,
          content: "import { createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from \"node:crypto\";\nimport type { IncomingMessage, ServerResponse } from \"node:http\";\nimport type { UserIdentity } from \"../../../shared/types/index.js\";\nimport { getDatabase } from \"../services/db.js\";\n\nconst SESSION_COOKIE = \"nova_app_session\";\nconst SESSION_TTL_MS = 1000 * 60 * 60 * 24;\nconst RATE_WINDOW_MS = 60_000;\nconst RATE_LIMIT_MAX = Number(process.env.AUTH_RATE_LIMIT_MAX || \"20\");\nconst loginAttempts = new Map<string, { count: number; resetAt: number }>();\n\nfunction getSigningSecret(): string {\n  const secret = process.env.SESSION_SECRET;\n  if (!secret || secret.length < 16) {\n    throw new Error(\"SESSION_SECRET environment variable is missing or too short (minimum 16 chars).\");\n  }\n  return secret;\n}\n\nexport function hashPassword(password: string): string {\n  const salt = randomBytes(16).toString(\"hex\");\n  const derived = scryptSync(password, salt, 64).toString(\"hex\");\n  return \"scrypt:\" + salt + \":\" + derived;\n}\n\nexport function verifyPassword(password: string, storedHash: string): boolean {\n  const parts = storedHash.split(\":\");\n  if (parts.length !== 3 || parts[0] !== \"scrypt\") return false;\n  const [, salt, expectedHex] = parts;\n  if (!salt || !expectedHex) return false;\n  const derived = scryptSync(password, salt, 64);\n  const expected = Buffer.from(expectedHex, \"hex\");\n  if (derived.length !== expected.length) return false;\n  return timingSafeEqual(derived, expected);\n}\n\nfunction hashSessionToken(token: string): string {\n  return createHmac(\"sha256\", getSigningSecret()).update(token).digest(\"hex\");\n}\n\nexport function checkAuthRateLimit(ip: string): boolean {\n  const now = Date.now();\n  const entry = loginAttempts.get(ip);\n  if (!entry || now > entry.resetAt) {\n    loginAttempts.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS });\n    return true;\n  }\n  if (entry.count >= RATE_LIMIT_MAX) return false;\n  entry.count += 1;\n  return true;\n}\n\nexport function createSession(userId: string): { token: string; expiresAt: string } {\n  const db = getDatabase();\n  const token = randomBytes(32).toString(\"base64url\");\n  const tokenHash = hashSessionToken(token);\n  const now = new Date();\n  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS).toISOString();\n  db.prepare(\"INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)\")\n    .run(randomUUID(), userId, tokenHash, expiresAt, now.toISOString());\n  return { token, expiresAt };\n}\n\nexport function extractTokenFromRequest(req: IncomingMessage): string | null {\n  const authHeader = req.headers.authorization;\n  if (typeof authHeader === \"string\" && authHeader.startsWith(\"Bearer \")) {\n    const token = authHeader.slice(7).trim();\n    if (token) return token;\n  }\n  const cookieHeader = req.headers.cookie;\n  if (typeof cookieHeader === \"string\") {\n    for (const part of cookieHeader.split(\";\")) {\n      const [k, ...rest] = part.trim().split(\"=\");\n      if (k === SESSION_COOKIE) return decodeURIComponent(rest.join(\"=\"));\n    }\n  }\n  return null;\n}\n\nexport function setSessionCookie(res: ServerResponse, token: string): void {\n  res.setHeader(\"Set-Cookie\", SESSION_COOKIE + \"=\" + encodeURIComponent(token) + \"; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400\");\n}\n\nexport function clearSessionCookie(res: ServerResponse): void {\n  res.setHeader(\"Set-Cookie\", SESSION_COOKIE + \"=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0\");\n}\n\nexport function revokeSession(token: string): void {\n  const db = getDatabase();\n  db.prepare(\"DELETE FROM sessions WHERE token_hash = ?\").run(hashSessionToken(token));\n}\n\nexport function requireAuth(req: IncomingMessage): UserIdentity | null {\n  const token = extractTokenFromRequest(req);\n  if (!token) return null;\n  const db = getDatabase();\n  const tokenHash = hashSessionToken(token);\n  const row = db.prepare(\n    \"SELECT u.id, u.email, u.name, u.created_at as createdAt, s.expires_at as expiresAt FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?\"\n  ).get(tokenHash) as (UserIdentity & { expiresAt: string }) | undefined;\n  if (!row) return null;\n  if (new Date(row.expiresAt).getTime() <= Date.now()) {\n    db.prepare(\"DELETE FROM sessions WHERE token_hash = ?\").run(tokenHash);\n    return null;\n  }\n  return { id: row.id, email: row.email, name: row.name, createdAt: row.createdAt };\n}\n",
        },
        {
          path: "backend/src/server.ts",
          language: "typescript",
          updatedAt: timestamp,
          content: "import { createServer, type IncomingMessage, type ServerResponse } from \"node:http\";\nimport { randomUUID } from \"node:crypto\";\nimport {\n  checkAuthRateLimit,\n  clearSessionCookie,\n  createSession,\n  extractTokenFromRequest,\n  hashPassword,\n  requireAuth,\n  revokeSession,\n  setSessionCookie,\n  verifyPassword,\n} from \"./middleware/auth.js\";\nimport { getDatabase } from \"./services/db.js\";\n\nconst HOST = process.env.HOST || \"127.0.0.1\";\nconst PORT = Number(process.env.PORT || \"4000\");\nconst SERVICE_NAME = __PROJECT_NAME__;\n\nfunction sendJson(res: ServerResponse, status: number, payload: unknown, correlationId: string): void {\n  res.writeHead(status, {\n    \"Content-Type\": \"application/json; charset=utf-8\",\n    \"X-Correlation-Id\": correlationId,\n  });\n  res.end(JSON.stringify(payload));\n}\n\nasync function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {\n  const chunks: Buffer[] = [];\n  let size = 0;\n  for await (const chunk of req) {\n    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);\n    size += buf.length;\n    if (size > 256 * 1024) throw new Error(\"Request body exceeds 256 KB limit.\");\n    chunks.push(buf);\n  }\n  const text = Buffer.concat(chunks).toString(\"utf8\").trim();\n  if (!text) return {};\n  const parsed = JSON.parse(text) as unknown;\n  if (!parsed || typeof parsed !== \"object\" || Array.isArray(parsed)) {\n    throw new Error(\"Request body must be a JSON object.\");\n  }\n  return parsed as Record<string, unknown>;\n}\n\ngetDatabase();\n\nconst server = createServer(async (req, res) => {\n  const correlationId = (req.headers[\"x-correlation-id\"] as string) || randomUUID();\n  const url = new URL(req.url || \"/\", \"http://127.0.0.1\");\n  const method = req.method || \"GET\";\n  const pathname = url.pathname;\n  const clientIp = req.socket.remoteAddress || \"127.0.0.1\";\n\n  try {\n    if (method === \"GET\" && pathname === \"/api/health\") {\n      getDatabase().prepare(\"SELECT 1\").get();\n      sendJson(res, 200, { status: \"ok\", service: SERVICE_NAME, database: \"connected\", timestamp: new Date().toISOString() }, correlationId);\n      return;\n    }\n    if (method === \"POST\" && pathname === \"/api/auth/register\") {\n      if (!checkAuthRateLimit(clientIp)) {\n        sendJson(res, 429, { error: \"Too many auth requests. Try again shortly.\" }, correlationId);\n        return;\n      }\n      const body = await readJson(req);\n      const email = typeof body.email === \"string\" ? body.email.trim().toLowerCase() : \"\";\n      const name = typeof body.name === \"string\" ? body.name.trim() : \"\";\n      const password = typeof body.password === \"string\" ? body.password : \"\";\n      if (!email || !email.includes(\"@\") || !name || password.length < 8) {\n        sendJson(res, 400, { error: \"Valid email, name, and password (min 8 chars) are required.\" }, correlationId);\n        return;\n      }\n      const db = getDatabase();\n      if (db.prepare(\"SELECT id FROM users WHERE email = ?\").get(email)) {\n        sendJson(res, 409, { error: \"An account with this email already exists.\" }, correlationId);\n        return;\n      }\n      const id = randomUUID();\n      const createdAt = new Date().toISOString();\n      db.prepare(\"INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)\")\n        .run(id, email, name, hashPassword(password), createdAt);\n      const session = createSession(id);\n      setSessionCookie(res, session.token);\n      sendJson(res, 201, { user: { id, email, name, createdAt }, token: session.token, expiresAt: session.expiresAt }, correlationId);\n      return;\n    }\n    if (method === \"POST\" && pathname === \"/api/auth/login\") {\n      if (!checkAuthRateLimit(clientIp)) {\n        sendJson(res, 429, { error: \"Too many login attempts. Try again shortly.\" }, correlationId);\n        return;\n      }\n      const body = await readJson(req);\n      const email = typeof body.email === \"string\" ? body.email.trim().toLowerCase() : \"\";\n      const password = typeof body.password === \"string\" ? body.password : \"\";\n      if (!email || !password) {\n        sendJson(res, 400, { error: \"Email and password are required.\" }, correlationId);\n        return;\n      }\n      const row = getDatabase().prepare(\"SELECT id, email, name, password_hash, created_at FROM users WHERE email = ?\").get(email) as { id: string; email: string; name: string; password_hash: string; created_at: string } | undefined;\n      if (!row || !verifyPassword(password, row.password_hash)) {\n        sendJson(res, 401, { error: \"Invalid email or password.\" }, correlationId);\n        return;\n      }\n      const session = createSession(row.id);\n      setSessionCookie(res, session.token);\n      sendJson(res, 200, { user: { id: row.id, email: row.email, name: row.name, createdAt: row.created_at }, token: session.token, expiresAt: session.expiresAt }, correlationId);\n      return;\n    }\n    if (method === \"GET\" && pathname === \"/api/auth/me\") {\n      const user = requireAuth(req);\n      if (!user) { sendJson(res, 401, { error: \"Authentication required.\" }, correlationId); return; }\n      sendJson(res, 200, { user }, correlationId);\n      return;\n    }\n    if (method === \"POST\" && pathname === \"/api/auth/logout\") {\n      const token = extractTokenFromRequest(req);\n      if (token) revokeSession(token);\n      clearSessionCookie(res);\n      sendJson(res, 200, { ok: true }, correlationId);\n      return;\n    }\n    if (method === \"GET\" && pathname === \"/api/tasks\") {\n      const user = requireAuth(req);\n      if (!user) { sendJson(res, 401, { error: \"Authentication required.\" }, correlationId); return; }\n      const rows = getDatabase().prepare(\"SELECT id, user_id as userId, title, completed, created_at as createdAt FROM tasks WHERE user_id = ? ORDER BY created_at DESC\").all(user.id) as Array<{ id: string; userId: string; title: string; completed: number; createdAt: string }>;\n      sendJson(res, 200, { tasks: rows.map((r) => ({ ...r, completed: Boolean(r.completed) })) }, correlationId);\n      return;\n    }\n    if (method === \"POST\" && pathname === \"/api/tasks\") {\n      const user = requireAuth(req);\n      if (!user) { sendJson(res, 401, { error: \"Authentication required.\" }, correlationId); return; }\n      const body = await readJson(req);\n      const title = typeof body.title === \"string\" ? body.title.trim() : \"\";\n      if (!title || title.length > 160) { sendJson(res, 400, { error: \"Task title is required (1-160 chars).\" }, correlationId); return; }\n      const id = randomUUID();\n      const createdAt = new Date().toISOString();\n      getDatabase().prepare(\"INSERT INTO tasks (id, user_id, title, completed, created_at) VALUES (?, ?, ?, 0, ?)\").run(id, user.id, title, createdAt);\n      sendJson(res, 201, { task: { id, userId: user.id, title, completed: false, createdAt } }, correlationId);\n      return;\n    }\n    if (method === \"DELETE\" && pathname.startsWith(\"/api/tasks/\")) {\n      const user = requireAuth(req);\n      if (!user) { sendJson(res, 401, { error: \"Authentication required.\" }, correlationId); return; }\n      const taskId = pathname.slice(\"/api/tasks/\".length);\n      const result = getDatabase().prepare(\"DELETE FROM tasks WHERE id = ? AND user_id = ?\").run(taskId, user.id);\n      if (result.changes === 0) { sendJson(res, 404, { error: \"Task not found.\" }, correlationId); return; }\n      sendJson(res, 200, { ok: true, id: taskId }, correlationId);\n      return;\n    }\n    sendJson(res, 404, { error: \"Route not found: \" + method + \" \" + pathname }, correlationId);\n  } catch (err) {\n    const message = err instanceof Error ? err.message : \"Internal server error\";\n    console.error(\"[API ERROR] \" + method + \" \" + pathname + \" (\" + correlationId + \"): \" + message);\n    sendJson(res, 500, { error: message, correlationId }, correlationId);\n  }\n});\n\nserver.listen(PORT, HOST, () => {\n  const addr = server.address();\n  const boundPort = typeof addr === \"object\" && addr ? addr.port : PORT;\n  console.log(\"[\" + SERVICE_NAME + \"] backend listening on http://\" + HOST + \":\" + boundPort);\n});\n".replace("__PROJECT_NAME__", JSON.stringify(projectName)),
        },
        {
          path: "frontend/index.html",
          language: "html",
          updatedAt: timestamp,
          content: [
            "<!doctype html>",
            '<html lang="en">',
            "  <head>",
            '    <meta charset="UTF-8" />',
            '    <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
            `    <title>${projectName}</title>`,
            "  </head>",
            "  <body>",
            '    <div id="root"></div>',
            '    <script type="module" src="/src/main.tsx"></script>',
            "  </body>",
            "</html>",
            "",
          ].join("\n"),
        },
        {
          path: "frontend/src/main.tsx",
          language: "typescript",
          updatedAt: timestamp,
          content: [
            'import { StrictMode } from "react";',
            'import { createRoot } from "react-dom/client";',
            'import App from "./App";',
            'import "./styles.css";',
            "",
            'createRoot(document.getElementById("root")!).render(',
            "  <StrictMode>",
            "    <App />",
            "  </StrictMode>",
            ");",
            "",
          ].join("\n"),
        },
        {
          path: "frontend/src/styles.css",
          language: "css",
          updatedAt: timestamp,
          content: [
            "* { box-sizing: border-box; }",
            "body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #f8fafc; }",
            ".shell { max-width: 720px; margin: 2rem auto; padding: 1.5rem; }",
            ".card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 1.25rem; margin-bottom: 1rem; }",
            ".row { display: flex; gap: 0.5rem; align-items: center; }",
            "input { flex: 1; padding: 0.55rem 0.75rem; border-radius: 8px; border: 1px solid #475569; background: #0f172a; color: #f8fafc; }",
            "button { padding: 0.55rem 0.9rem; border-radius: 8px; border: none; background: #6366f1; color: white; font-weight: 600; cursor: pointer; }",
            "button.secondary { background: #334155; }",
            ".badge { display: inline-block; font-size: 0.75rem; padding: 0.2rem 0.55rem; border-radius: 999px; background: #064e3b; color: #6ee7b7; }",
            ".error { color: #fca5a5; font-size: 0.875rem; }",
            "ul { list-style: none; padding: 0; margin: 0.75rem 0 0; }",
            "li { display: flex; justify-content: space-between; align-items: center; padding: 0.55rem 0; border-bottom: 1px solid #334155; }",
            "",
          ].join("\n"),
        },
        {
          path: "frontend/src/App.tsx",
          language: "typescript",
          updatedAt: timestamp,
          content: "import { useEffect, useState, type FormEvent } from \"react\";\nimport type { HealthPayload, TaskItem, UserIdentity } from \"../../shared/types/index\";\n\nexport default function App() {\n  const [health, setHealth] = useState<HealthPayload | null>(null);\n  const [user, setUser] = useState<UserIdentity | null>(null);\n  const [token, setToken] = useState<string>(\"\");\n  const [tasks, setTasks] = useState<TaskItem[]>([]);\n  const [mode, setMode] = useState<\"register\" | \"login\">(\"register\");\n  const [email, setEmail] = useState(\"\");\n  const [name, setName] = useState(\"\");\n  const [password, setPassword] = useState(\"\");\n  const [newTask, setNewTask] = useState(\"\");\n  const [error, setError] = useState<string | null>(null);\n\n  useEffect(() => {\n    fetch(\"/api/health\")\n      .then((r) => r.json())\n      .then((data: HealthPayload) => setHealth(data))\n      .catch(() => setError(\"Backend API is unreachable via /api proxy.\"));\n  }, []);\n\n  const loadTasks = async (authToken: string) => {\n    const res = await fetch(\"/api/tasks\", { headers: { Authorization: \"Bearer \" + authToken } });\n    if (res.ok) {\n      const data = (await res.json()) as { tasks: TaskItem[] };\n      setTasks(data.tasks);\n    }\n  };\n\n  const handleAuth = async (e: FormEvent) => {\n    e.preventDefault();\n    setError(null);\n    const endpoint = mode === \"register\" ? \"/api/auth/register\" : \"/api/auth/login\";\n    const res = await fetch(endpoint, {\n      method: \"POST\",\n      headers: { \"Content-Type\": \"application/json\" },\n      body: JSON.stringify(mode === \"register\" ? { email, name, password } : { email, password }),\n    });\n    const data = (await res.json()) as { user?: UserIdentity; token?: string; error?: string };\n    if (!res.ok || !data.user || !data.token) {\n      setError(data.error || \"Authentication failed.\");\n      return;\n    }\n    setUser(data.user);\n    setToken(data.token);\n    setPassword(\"\");\n    await loadTasks(data.token);\n  };\n\n  const handleCreateTask = async (e: FormEvent) => {\n    e.preventDefault();\n    if (!newTask.trim() || !token) return;\n    setError(null);\n    const res = await fetch(\"/api/tasks\", {\n      method: \"POST\",\n      headers: { \"Content-Type\": \"application/json\", Authorization: \"Bearer \" + token },\n      body: JSON.stringify({ title: newTask.trim() }),\n    });\n    const data = (await res.json()) as { task?: TaskItem; error?: string };\n    if (!res.ok || !data.task) { setError(data.error || \"Could not create task.\"); return; }\n    setTasks((prev) => [data.task!, ...prev]);\n    setNewTask(\"\");\n  };\n\n  const handleDeleteTask = async (id: string) => {\n    if (!token) return;\n    const res = await fetch(\"/api/tasks/\" + id, { method: \"DELETE\", headers: { Authorization: \"Bearer \" + token } });\n    if (res.ok) setTasks((prev) => prev.filter((t) => t.id !== id));\n  };\n\n  const handleLogout = async () => {\n    if (token) await fetch(\"/api/auth/logout\", { method: \"POST\", headers: { Authorization: \"Bearer \" + token } });\n    setUser(null); setToken(\"\"); setTasks([]);\n  };\n\n  return (\n    <main className=\"shell\">\n      <div className=\"card\">\n        <div className=\"row\" style={{ justifyContent: \"space-between\" }}>\n          <h1 style={{ margin: 0, fontSize: \"1.35rem\" }}>__PROJECT_TITLE__</h1>\n          <span className=\"badge\">{health ? \"API \" + health.status + \" · SQLite \" + health.database : \"Connecting...\"}</span>\n        </div>\n        <p style={{ color: \"#94a3b8\", fontSize: \"0.875rem\", marginBottom: 0 }}>Full-stack React + Node.js + SQLite app running through NOVA local preview proxy.</p>\n      </div>\n      {error && <p className=\"error\">{error}</p>}\n      {!user ? (\n        <form className=\"card\" onSubmit={handleAuth}>\n          <div className=\"row\" style={{ marginBottom: \"0.75rem\" }}>\n            <button type=\"button\" className={mode === \"register\" ? \"\" : \"secondary\"} onClick={() => setMode(\"register\")}>Register</button>\n            <button type=\"button\" className={mode === \"login\" ? \"\" : \"secondary\"} onClick={() => setMode(\"login\")}>Login</button>\n          </div>\n          <div style={{ display: \"grid\", gap: \"0.5rem\" }}>\n            {mode === \"register\" && <input placeholder=\"Full name\" value={name} onChange={(e) => setName(e.target.value)} required />}\n            <input type=\"email\" placeholder=\"Email address\" value={email} onChange={(e) => setEmail(e.target.value)} required />\n            <input type=\"password\" placeholder=\"Password (min 8 chars)\" value={password} onChange={(e) => setPassword(e.target.value)} minLength={8} required />\n            <button type=\"submit\">{mode === \"register\" ? \"Create Account\" : \"Sign In\"}</button>\n          </div>\n        </form>\n      ) : (\n        <div className=\"card\">\n          <div className=\"row\" style={{ justifyContent: \"space-between\", marginBottom: \"0.75rem\" }}>\n            <strong>Signed in as {user.name} ({user.email})</strong>\n            <button type=\"button\" className=\"secondary\" onClick={handleLogout}>Logout</button>\n          </div>\n          <form className=\"row\" onSubmit={handleCreateTask}>\n            <input placeholder=\"Add a SQLite-persisted task...\" value={newTask} onChange={(e) => setNewTask(e.target.value)} />\n            <button type=\"submit\">Add</button>\n          </form>\n          <ul>\n            {tasks.map((t) => (\n              <li key={t.id}><span>{t.title}</span><button type=\"button\" className=\"secondary\" onClick={() => handleDeleteTask(t.id)}>Delete</button></li>\n            ))}\n          </ul>\n        </div>\n      )}\n    </main>\n  );\n}\n".replace("__PROJECT_TITLE__", projectName),
        },
        {
          path: "README.md",
          language: "markdown",
          updatedAt: timestamp,
          content: [
            `# ${projectName}`,
            "",
            "Full-stack React + Node.js + SQLite + Authentication application scaffolded by NOVA BUILDER.",
            "",
            "## Structure",
            "- frontend/ — React + TypeScript UI calling relative /api/* routes",
            "- backend/ — Node.js + TypeScript HTTP API server with scrypt auth & SQLite",
            "- shared/types/ — Shared TypeScript contracts",
            "- database/migrations/ — Idempotent SQL migrations",
            "",
            "## Security Note",
            "Authentication scaffolding is designed for local development and requires an external security review before production deployment.",
            "",
          ].join("\n"),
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
