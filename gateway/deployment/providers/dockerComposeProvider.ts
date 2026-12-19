import type {
  DeploymentProviderSummary,
  DeploymentTargetConfig,
  DeploymentValidationResult,
  ExecuteDeploymentRequest,
  GeneratedDeployArtifact,
} from "../../../src/core/deployment/contracts.js";
import type {
  ServerDeploymentContext,
  ServerDeploymentProvider,
} from "../types.js";

export class DockerComposeDeploymentProvider implements ServerDeploymentProvider {
  public readonly id = "docker-compose";
  public readonly name = "Docker Compose / Self-Hosted";
  public readonly kind = "docker-compose" as const;
  public readonly credentialEnvVars = [] as const;
  public readonly capabilities = {
    staticSites: true,
    serverFunctions: true,
    customDomains: true,
    previewDeployments: false,
    portableExport: true,
    requiresExternalAccount: false,
    supportsDirectApiDeploy: false,
    supportsCancellation: false,
    supportsRollback: false,
    supportsConfigGeneration: true,
    notes:
      "Produces self-hosted Dockerfile + docker-compose.yml (SQLite or PostgreSQL). Does not execute remote deployments.",
  };

  public getSummary(): DeploymentProviderSummary {
    return {
      id: this.id,
      name: this.name,
      kind: this.kind,
      availability: "ready",
      authenticated: true,
      credentialEnvVars: [],
      capabilities: this.capabilities,
      summary:
        "Ready · Generates self-hosted Dockerfile, docker-compose.yml, and .env.example",
    };
  }

  public validateConfig(
    config: DeploymentTargetConfig
  ): DeploymentValidationResult {
    const issues: string[] = [];
    if (!config.targetName.trim()) {
      issues.push("Container stack name (targetName) is required.");
    }
    return { valid: issues.length === 0, connectorId: this.id, issues, warnings: [] };
  }

  public prepareArtifacts(
    request: ExecuteDeploymentRequest,
    ctx: ServerDeploymentContext
  ): {
    artifacts: GeneratedDeployArtifact[];
    instructions: string[];
    summary: string;
  } {
    const slug = request.config.targetName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, "-");
    const dbEngine = request.config.databaseEngine ?? "postgresql";
    const isStatic =
      ctx.runtimeKind === "static-web" || ctx.runtimeKind === "vite-react";

    const dockerfile = isStatic
      ? `FROM node:22-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci || npm install
COPY . .
RUN npm run build || true

FROM nginx:alpine
COPY --from=builder /app/dist /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
`
      : `FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev || npm install --omit=dev
COPY . .
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000
EXPOSE 3000
CMD ["npm", "start"]
`;

    const compose =
      dbEngine === "postgresql" && !isStatic
        ? `services:
  app:
    build: .
    container_name: ${slug}-app
    ports:
      - "3000:3000"
    env_file:
      - .env
    environment:
      - NODE_ENV=production
    depends_on:
      postgres:
        condition: service_healthy
    restart: unless-stopped

  postgres:
    image: postgres:16-alpine
    container_name: ${slug}-postgres
    environment:
      POSTGRES_USER: postgres
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD:-changeme}
      POSTGRES_DB: ${slug.replace(/-/g, "_")}
    volumes:
      - pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U postgres"]
      interval: 5s
      timeout: 5s
      retries: 5

volumes:
  pgdata:
`
        : `services:
  app:
    build: .
    container_name: ${slug}-app
    ports:
      - "${isStatic ? "8080:80" : "3000:3000"}"
    env_file:
      - .env
    restart: unless-stopped
`;

    const artifacts: GeneratedDeployArtifact[] = [
      { path: "Dockerfile", content: dockerfile, description: "Production Dockerfile" },
      {
        path: "docker-compose.yml",
        content: compose,
        description: `Docker Compose stack (${dbEngine})`,
      },
    ];

    return {
      artifacts,
      instructions: [
        "Export the portable project ZIP with Docker files enabled.",
        "Copy .env.example to .env and set strong production secrets (SESSION_SECRET, DATABASE_URL).",
        "Run: docker compose up --build -d",
      ],
      summary: `Prepared Docker Compose package for "${slug}" (${dbEngine}). Not executed remotely.`,
    };
  }
}
