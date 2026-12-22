import type { Project, ProjectFile, ProjectTemplateId } from "../projects/models";
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
} from "../settings/models";

export interface StorageRecoveryResult<T> {
  value: T;
  repaired: boolean;
  issues: string[];
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const VALID_TEMPLATES = new Set<ProjectTemplateId>([
  "blank-ts",
  "react-web",
  "fullstack-api",
  "fullstack-app",
]);

function repairProjectFiles(rawFiles: unknown, issues: string[]): ProjectFile[] {
  if (!Array.isArray(rawFiles)) {
    issues.push("Project files list was missing or invalid; initialized empty file list.");
    return [];
  }
  const now = new Date().toISOString();
  const valid: ProjectFile[] = [];
  for (let i = 0; i < rawFiles.length; i++) {
    const item = rawFiles[i];
    if (!isRecord(item) || typeof item.path !== "string" || !item.path.trim()) {
      issues.push(`Skipped corrupted file entry at index ${i}.`);
      continue;
    }
    valid.push({
      path: item.path,
      content: typeof item.content === "string" ? item.content : "",
      language: typeof item.language === "string" ? item.language : "plaintext",
      updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : now,
    });
  }
  return valid;
}

export function validateAndRepairProjectRecord(
  raw: unknown
): StorageRecoveryResult<Project> | null {
  if (!isRecord(raw) || typeof raw.id !== "string" || !raw.id.trim()) {
    return null;
  }
  const issues: string[] = [];
  const now = new Date().toISOString();
  const name =
    typeof raw.name === "string" && raw.name.trim()
      ? raw.name
      : (issues.push("Missing project name; restored fallback title."), `Recovered Project (${raw.id.slice(0, 8)})`);
  const description = typeof raw.description === "string" ? raw.description : "";
  const rawMeta = isRecord(raw.metadata) ? raw.metadata : {};
  const templateId: ProjectTemplateId =
    typeof rawMeta.templateId === "string" &&
    VALID_TEMPLATES.has(rawMeta.templateId as ProjectTemplateId)
      ? (rawMeta.templateId as ProjectTemplateId)
      : "react-web";
  const files = repairProjectFiles(raw.files, issues);
  const createdAt = typeof raw.createdAt === "string" ? raw.createdAt : now;
  const updatedAt = typeof raw.updatedAt === "string" ? raw.updatedAt : now;

  const project: Project = {
    id: raw.id,
    name,
    description,
    createdAt,
    updatedAt,
    metadata: {
      templateId,
      framework:
        typeof rawMeta.framework === "string" && rawMeta.framework
          ? rawMeta.framework
          : "React + TypeScript",
      schemaVersion:
        typeof rawMeta.schemaVersion === "number" &&
        Number.isFinite(rawMeta.schemaVersion)
          ? rawMeta.schemaVersion
          : 1,
      tags: Array.isArray(rawMeta.tags)
        ? rawMeta.tags.filter((t): t is string => typeof t === "string")
        : [],
      ...(rawMeta.runtimePreferences && isRecord(rawMeta.runtimePreferences)
        ? {
            runtimePreferences:
              rawMeta.runtimePreferences as Project["metadata"]["runtimePreferences"],
          }
        : {}),
    },
    files,
  };

  return {
    value: project,
    repaired: issues.length > 0,
    issues,
  };
}

export function validateAndRepairSettingsRecord(
  raw: unknown
): StorageRecoveryResult<AppSettings> {
  if (!isRecord(raw)) {
    return {
      value: { ...DEFAULT_APP_SETTINGS },
      repaired: true,
      issues: ["Settings record was corrupted; restored default settings."],
    };
  }
  const issues: string[] = [];
  const merged: AppSettings = {
    ...DEFAULT_APP_SETTINGS,
    defaultAIProviderId:
      typeof raw.defaultAIProviderId === "string" && raw.defaultAIProviderId
        ? raw.defaultAIProviderId
        : (issues.push("Restored default AI provider."), DEFAULT_APP_SETTINGS.defaultAIProviderId),
    defaultAIModel:
      typeof raw.defaultAIModel === "string" && raw.defaultAIModel
        ? raw.defaultAIModel
        : DEFAULT_APP_SETTINGS.defaultAIModel,
    providerEndpoints: isRecord(raw.providerEndpoints)
      ? (raw.providerEndpoints as Record<string, string>)
      : { ...DEFAULT_APP_SETTINGS.providerEndpoints },
    localInferenceEndpoint:
      typeof raw.localInferenceEndpoint === "string" && raw.localInferenceEndpoint
        ? raw.localInferenceEndpoint
        : DEFAULT_APP_SETTINGS.localInferenceEndpoint,
    requestTimeoutMs:
      typeof raw.requestTimeoutMs === "number" && Number.isFinite(raw.requestTimeoutMs)
        ? raw.requestTimeoutMs
        : DEFAULT_APP_SETTINGS.requestTimeoutMs,
    genericHttpConfig: isRecord(raw.genericHttpConfig)
      ? ({
          ...DEFAULT_APP_SETTINGS.genericHttpConfig,
          ...raw.genericHttpConfig,
        } as AppSettings["genericHttpConfig"])
      : { ...DEFAULT_APP_SETTINGS.genericHttpConfig },
    defaultDeploymentConnectorId:
      typeof raw.defaultDeploymentConnectorId === "string" &&
      raw.defaultDeploymentConnectorId
        ? raw.defaultDeploymentConnectorId
        : DEFAULT_APP_SETTINGS.defaultDeploymentConnectorId,
    editorFontSize:
      typeof raw.editorFontSize === "number" && Number.isFinite(raw.editorFontSize)
        ? raw.editorFontSize
        : DEFAULT_APP_SETTINGS.editorFontSize,
    updatedAt:
      typeof raw.updatedAt === "string"
        ? raw.updatedAt
        : new Date().toISOString(),
  };

  return {
    value: merged,
    repaired: issues.length > 0,
    issues,
  };
}
