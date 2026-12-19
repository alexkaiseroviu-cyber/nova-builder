import type { RuntimeAdapterId } from "../../src/core/runtime/contracts.js";

/**
 * Shared Dockerfile / docker-compose.yml generators used by both the portable
 * ZIP exporter and the Docker Compose deployment provider, so the two no longer
 * drift apart. Each caller selects a named profile that reproduces exactly the
 * output it produced before the templates were unified.
 */

export type DatabaseEngine = "sqlite" | "postgresql";

const NODE_BASE_IMAGE = "node:22-alpine";
const NGINX_BASE_IMAGE = "nginx:alpine";
const POSTGRES_IMAGE = "postgres:16-alpine";
const APP_PORT = 3000;
const STATIC_PORT = 80;
const STATIC_HOST_PORT = 8080;
const POSTGRES_PORT = 5432;

const STATIC_DOCKERFILE = `FROM ${NODE_BASE_IMAGE} AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci || npm install
COPY . .
RUN npm run build || true

FROM ${NGINX_BASE_IMAGE}
COPY --from=builder /app/dist /usr/share/nginx/html
EXPOSE ${STATIC_PORT}
CMD ["nginx", "-g", "daemon off;"]
`;

const NODE_DOCKERFILE = `FROM ${NODE_BASE_IMAGE}
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev || npm install --omit=dev
COPY . .
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=${APP_PORT}
EXPOSE ${APP_PORT}
CMD ["npm", "start"]
`;

export function isStaticRuntimeKind(
  runtimeKind: RuntimeAdapterId | string | null | undefined
): boolean {
  return runtimeKind === "static-web" || runtimeKind === "vite-react";
}

export function generateDockerfile(options: { staticSite: boolean }): string {
  return options.staticSite ? STATIC_DOCKERFILE : NODE_DOCKERFILE;
}

export interface DockerComposeTemplateOptions {
  slug: string;
  databaseEngine: DatabaseEngine;
  /** Static sites are served by nginx on port 80 (provider profile only). */
  staticSite?: boolean;
  /**
   * - "portable-export": keeps the exported ZIP compose file unchanged
   *   (SQLite data volume, literal `changeme` password, DATABASE_URL env,
   *   published postgres port, postgres stack regardless of static site).
   * - "deployment-provider": keeps the deploy-tab manifest unchanged
   *   (`${POSTGRES_PASSWORD:-changeme}`, no published postgres port, static
   *   sites mapped to 8080:80, no postgres stack for static sites).
   */
  profile: "portable-export" | "deployment-provider";
}

function postgresPasswordExpression(
  profile: DockerComposeTemplateOptions["profile"]
): string {
  return profile === "portable-export"
    ? "changeme"
    : "$" + "{POSTGRES_PASSWORD:-changeme}";
}

export function generateDockerCompose(
  options: DockerComposeTemplateOptions
): string {
  const { slug, databaseEngine, profile } = options;
  const isExport = profile === "portable-export";
  const staticSite = options.staticSite === true;
  const dbName = slug.replace(/-/g, "_");

  const usePostgresStack =
    databaseEngine === "postgresql" && (isExport || !staticSite);

  if (usePostgresStack) {
    const databaseUrlLine = isExport
      ? `      - DATABASE_URL=postgresql://postgres:changeme@postgres:${POSTGRES_PORT}/${dbName}\n`
      : "";
    const postgresPorts = isExport
      ? `    ports:\n      - "${POSTGRES_PORT}:${POSTGRES_PORT}"\n`
      : "";
    return `services:
  app:
    build: .
    container_name: ${slug}-app
    ports:
      - "${APP_PORT}:${APP_PORT}"
    env_file:
      - .env
    environment:
      - NODE_ENV=production
${databaseUrlLine}    depends_on:
      postgres:
        condition: service_healthy
    restart: unless-stopped

  postgres:
    image: ${POSTGRES_IMAGE}
    container_name: ${slug}-postgres
    environment:
      POSTGRES_USER: postgres
      POSTGRES_PASSWORD: ${postgresPasswordExpression(profile)}
      POSTGRES_DB: ${dbName}
${postgresPorts}    volumes:
      - pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U postgres"]
      interval: 5s
      timeout: 5s
      retries: 5

volumes:
  pgdata:
`;
  }

  if (isExport) {
    return `services:
  app:
    build: .
    container_name: ${slug}-app
    ports:
      - "${APP_PORT}:${APP_PORT}"
    env_file:
      - .env
    volumes:
      - appdata:/app/data
    restart: unless-stopped

volumes:
  appdata:
`;
  }

  const portMapping = staticSite
    ? `${STATIC_HOST_PORT}:${STATIC_PORT}`
    : `${APP_PORT}:${APP_PORT}`;
  return `services:
  app:
    build: .
    container_name: ${slug}-app
    ports:
      - "${portMapping}"
    env_file:
      - .env
    restart: unless-stopped
`;
}
