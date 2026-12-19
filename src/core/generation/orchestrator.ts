import type { GatewayAIClient } from "../ai/gatewayClient";
import type { Project } from "../projects/models";
import { ProjectNotFoundError } from "../projects/projectService";
import type { NovaStorageAdapter } from "../storage/storageAdapter";
import {
  applyOperationsAtomically,
  buildSnapshotsAndDiffs,
  restoreSnapshotsAtomically,
} from "./changeApplicator";
import { buildGenerationContext } from "./contextBuilder";
import type { GenerationRecord, GenerationRequest } from "./models";
import { parseGenerationResponse } from "./responseParser";

function generateRecordId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `gen_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export interface GeneratePlanCallbacks {
  onDelta?: (chunk: string, accumulated: string) => void;
}

export class GenerationOrchestrator {
  private readonly storage: NovaStorageAdapter;
  private readonly gatewayClient: GatewayAIClient;

  constructor(storage: NovaStorageAdapter, gatewayClient: GatewayAIClient) {
    this.storage = storage;
    this.gatewayClient = gatewayClient;
  }

  public async listHistory(projectId: string): Promise<GenerationRecord[]> {
    return this.storage.listGenerations(projectId);
  }

  public async generatePlan(
    request: GenerationRequest,
    callbacks: GeneratePlanCallbacks = {},
    signal?: AbortSignal
  ): Promise<GenerationRecord> {
    const prompt = request.prompt.trim();
    if (!prompt) {
      throw new Error("Generation prompt cannot be empty.");
    }

    const project = await this.storage.getProject(request.projectId);
    if (!project) {
      throw new ProjectNotFoundError(request.projectId);
    }

    const builtContext = buildGenerationContext(project, prompt, {
      activeFilePath: request.activeFilePath,
    });

    const recordId = generateRecordId();
    const createdAt = new Date().toISOString();

    let accumulated = "";
    let streamErrorMessage: string | null = null;

    await this.gatewayClient.stream(
      {
        providerId: request.providerId,
        model: request.model,
        messages: builtContext.messages,
        baseUrl: request.baseUrl,
        timeoutMs: request.timeoutMs,
        genericHttp: request.genericHttp,
      },
      (event) => {
        if (event.type === "delta") {
          accumulated += event.content;
          callbacks.onDelta?.(event.content, accumulated);
        } else if (event.type === "done") {
          accumulated = event.content || accumulated;
        } else if (event.type === "error") {
          streamErrorMessage = `[${event.error.category}] ${event.error.message}`;
        }
      },
      signal
    );

    if (signal?.aborted) {
      const cancelledRecord: GenerationRecord = {
        id: recordId,
        projectId: project.id,
        prompt,
        providerId: request.providerId,
        model: request.model,
        status: "cancelled",
        operations: [],
        snapshots: [],
        diffSummaries: [],
        rawOutputExcerpt: accumulated.slice(0, 1200),
        error: "Generation was cancelled before completion.",
        createdAt,
      };
      await this.storage.saveGeneration(cancelledRecord);
      return cancelledRecord;
    }

    if (streamErrorMessage) {
      const failedRecord: GenerationRecord = {
        id: recordId,
        projectId: project.id,
        prompt,
        providerId: request.providerId,
        model: request.model,
        status: "failed",
        operations: [],
        snapshots: [],
        diffSummaries: [],
        rawOutputExcerpt: accumulated.slice(0, 1200),
        error: streamErrorMessage,
        createdAt,
      };
      await this.storage.saveGeneration(failedRecord);
      return failedRecord;
    }

    try {
      const existingPaths = new Set(project.files.map((f) => f.path));
      const plan = parseGenerationResponse(accumulated, { existingPaths });
      const { snapshots, diffSummaries } = buildSnapshotsAndDiffs(
        project,
        plan.operations
      );

      const plannedRecord: GenerationRecord = {
        id: recordId,
        projectId: project.id,
        prompt,
        providerId: request.providerId,
        model: request.model,
        status: "planned",
        plan,
        operations: plan.operations,
        snapshots,
        diffSummaries,
        rawOutputExcerpt: accumulated.slice(0, 1200),
        createdAt,
      };
      await this.storage.saveGeneration(plannedRecord);
      return plannedRecord;
    } catch (err) {
      const failedRecord: GenerationRecord = {
        id: recordId,
        projectId: project.id,
        prompt,
        providerId: request.providerId,
        model: request.model,
        status: "failed",
        operations: [],
        snapshots: [],
        diffSummaries: [],
        rawOutputExcerpt: accumulated.slice(0, 1200),
        error:
          err instanceof Error
            ? err.message
            : "Failed to parse generation output.",
        createdAt,
      };
      await this.storage.saveGeneration(failedRecord);
      return failedRecord;
    }
  }

  public async applyGeneration(
    recordId: string
  ): Promise<{ project: Project; record: GenerationRecord }> {
    const record = await this.storage.getGeneration(recordId);
    if (!record) {
      throw new Error(`Generation record "${recordId}" was not found.`);
    }
    if (record.status !== "planned") {
      throw new Error(
        `Generation "${recordId}" cannot be applied from status "${record.status}".`
      );
    }

    const project = await this.storage.getProject(record.projectId);
    if (!project) {
      throw new ProjectNotFoundError(record.projectId);
    }

    const { snapshots, diffSummaries } = buildSnapshotsAndDiffs(
      project,
      record.operations
    );
    const updatedProject = applyOperationsAtomically(project, record.operations);

    await this.storage.saveProject(updatedProject);

    const appliedRecord: GenerationRecord = {
      ...record,
      status: "applied",
      snapshots,
      diffSummaries,
      appliedAt: new Date().toISOString(),
    };
    await this.storage.saveGeneration(appliedRecord);

    return { project: updatedProject, record: appliedRecord };
  }

  public async rollbackGeneration(
    recordId: string
  ): Promise<{ project: Project; record: GenerationRecord }> {
    const record = await this.storage.getGeneration(recordId);
    if (!record) {
      throw new Error(`Generation record "${recordId}" was not found.`);
    }
    if (record.status !== "applied") {
      throw new Error(
        `Only applied generations can be rolled back (current status: "${record.status}").`)
      ;
    }

    const project = await this.storage.getProject(record.projectId);
    if (!project) {
      throw new ProjectNotFoundError(record.projectId);
    }

    const restoredProject = restoreSnapshotsAtomically(project, record.snapshots);
    await this.storage.saveProject(restoredProject);

    const rolledBackRecord: GenerationRecord = {
      ...record,
      status: "rolled_back",
      rolledBackAt: new Date().toISOString(),
    };
    await this.storage.saveGeneration(rolledBackRecord);

    return { project: restoredProject, record: rolledBackRecord };
  }
}
