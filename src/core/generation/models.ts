import type { GenericHttpProviderConfig } from "../ai/contracts";

export type FileChangeAction = "create" | "update" | "delete";

export interface FileChangeOperation {
  action: FileChangeAction;
  path: string;
  content?: string;
  rationale?: string;
}

export interface GenerationPlan {
  summary: string;
  architectureNotes: string[];
  operations: FileChangeOperation[];
}

export interface FileSnapshot {
  path: string;
  existedBefore: boolean;
  previousContent: string | null;
  previousLanguage: string | null;
  nextContent: string | null;
}

export interface DiffLine {
  type: "context" | "added" | "removed";
  text: string;
}

export interface DiffSummary {
  path: string;
  action: FileChangeAction;
  linesAdded: number;
  linesRemoved: number;
  previewLines: DiffLine[];
  rationale?: string;
}

export type GenerationStatus =
  | "pending"
  | "streaming"
  | "planned"
  | "applied"
  | "rolled_back"
  | "failed"
  | "cancelled";

export interface GenerationRecord {
  id: string;
  projectId: string;
  prompt: string;
  providerId: string;
  model: string;
  status: GenerationStatus;
  plan?: GenerationPlan;
  operations: FileChangeOperation[];
  snapshots: FileSnapshot[];
  diffSummaries: DiffSummary[];
  rawOutputExcerpt: string;
  error?: string;
  createdAt: string;
  appliedAt?: string;
  rolledBackAt?: string;
}

export interface GenerationRequest {
  projectId: string;
  prompt: string;
  activeFilePath?: string | null;
  providerId: string;
  model: string;
  baseUrl?: string;
  timeoutMs?: number;
  genericHttp?: GenericHttpProviderConfig;
}

export class GenerationParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GenerationParseError";
  }
}
