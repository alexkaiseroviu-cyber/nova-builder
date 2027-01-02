// Worker Error Types and Recovery

import { WORKER_ERROR_CODES } from "./worker-protocol.ts";

export class OmniWorkerError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly cause?: unknown
  ) {
    super(message);
    this.name = "OmniWorkerError";
  }
}

export class WorkerInitializationError extends OmniWorkerError {
  constructor(message: string, cause?: unknown) {
    super(WORKER_ERROR_CODES.NOT_INITIALIZED, message, cause);
    this.name = "WorkerInitializationError";
  }
}

export class WorkerExecutionError extends OmniWorkerError {
  constructor(message: string, cause?: unknown) {
    super(WORKER_ERROR_CODES.INVALID_STATE, message, cause);
    this.name = "WorkerExecutionError";
  }
}

export class WorkerTimeoutError extends OmniWorkerError {
  constructor(message: string) {
    super(WORKER_ERROR_CODES.TIMEOUT, message);
    this.name = "WorkerTimeoutError";
  }
}

export class WorkerCrashError extends OmniWorkerError {
  constructor(message: string, cause?: unknown) {
    super("WORKER_CRASHED", message, cause);
    this.name = "WorkerCrashError";
  }
}

export function isWorkerError(error: unknown): error is OmniWorkerError {
  return error instanceof OmniWorkerError;
}

export function normalizeWorkerError(error: unknown): OmniWorkerError {
  if (isWorkerError(error)) return error;
  if (error instanceof Error) {
    return new OmniWorkerError("UNKNOWN", error.message, error);
  }
  return new OmniWorkerError("UNKNOWN", String(error));
}
