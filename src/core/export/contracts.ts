import type { RuntimeAdapterId, RuntimeFileInput } from "../runtime/contracts.js";

export interface ExportProjectOptions {
  includeDocker?: boolean;
  includeCiWorkflow?: boolean;
  includeProviderConfigs?: ("vercel" | "render" | "cloudflare")[];
  databaseEngine?: "sqlite" | "postgresql";
}

export interface ExportExcludedEntry {
  path: string;
  reason: string;
}

export interface ExportManifestEntry {
  path: string;
  sizeBytes: number;
  sha256: string;
  generated: boolean;
}

export interface ExportManifest {
  schemaVersion: 1;
  projectId: string;
  projectName: string;
  runtimeKind: RuntimeAdapterId | null;
  exportedAt: string;
  novaBuilderVersion: string;
  entryCount: number;
  totalBytes: number;
  files: ExportManifestEntry[];
}

export interface ExportReport {
  projectId: string;
  projectName: string;
  archiveFileName: string;
  archiveSizeBytes: number;
  archiveSha256: string;
  runtimeKind: RuntimeAdapterId | null;
  includedFiles: string[];
  generatedFiles: string[];
  excludedFiles: ExportExcludedEntry[];
  warnings: string[];
  missingRequirements: string[];
  manifestValid: boolean;
  exportedAt: string;
}

export interface ExportProjectRequest {
  projectId: string;
  projectName: string;
  files: RuntimeFileInput[];
  options?: ExportProjectOptions;
}

export interface ExportProjectResponse {
  report: ExportReport;
  manifest: ExportManifest;
  archiveBase64: string;
}

const SECRET_FILE_PATTERNS: readonly RegExp[] = [
  /(^|\/)\.env$/i,
  /(^|\/)\.env\.(?!example$|sample$|template$).+/i,
  /(^|\/)\.nova-data(\/|$)/i,
  /(^|\/)node_modules(\/|$)/i,
  /(^|\/)\.git(\/|$)/i,
  /(^|\/)dist(\/|$)/i,
  /(^|\/)dist-gateway(\/|$)/i,
  /(^|\/)\.cache(\/|$)/i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.sqlite(-wal|-shm)?$/i,
  /\.db$/i,
  /\.log$/i,
];

const INLINE_SECRET_PATTERNS: readonly { name: string; regex: RegExp }[] = [
  { name: "OpenAI API Key", regex: /sk-[A-Za-z0-9]{20,}/ },
  { name: "Anthropic API Key", regex: /sk-ant-[A-Za-z0-9_-]{20,}/ },
  { name: "AWS Access Key", regex: /AKIA[0-9A-Z]{16}/ },
  {
    name: "Private Key Block",
    regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  },
  {
    name: "Postgres Credentials URL",
    regex: /postgres(?:ql)?:\/\/[^:\s"']+:[^@\s"']+@[^/\s"']+/i,
  },
];

export function classifyExcludedExportPath(filePath: string): string | null {
  const normalized = filePath.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!normalized || normalized.startsWith("/") || normalized.includes("..")) {
    return "Blocked unsafe or traversal path.";
  }
  for (const pattern of SECRET_FILE_PATTERNS) {
    if (pattern.test(normalized)) {
      if (/\.env/i.test(normalized)) {
        return "Excluded local environment / secret file (.env). Only .env.example is exported.";
      }
      if (/\.nova-data|\.sqlite|\.db$/i.test(normalized)) {
        return "Excluded internal local database or NOVA workspace metadata.";
      }
      if (/node_modules|\.git|dist|\.cache|\.log$/i.test(normalized)) {
        return "Excluded build cache, dependencies, logs, or VCS directory.";
      }
      return "Excluded private key or certificate material.";
    }
  }
  return null;
}

export function scanContentForExposedSecrets(
  filePath: string,
  content: string
): string[] {
  const findings: string[] = [];
  for (const pattern of INLINE_SECRET_PATTERNS) {
    if (pattern.regex.test(content)) {
      findings.push(`Potential ${pattern.name} detected in ${filePath}`);
    }
  }
  return findings;
}
