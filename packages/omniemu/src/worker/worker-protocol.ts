// Worker Protocol - Typed message contracts for OMNIEMU Web Worker communication

// ===== Request Types (Main Thread -> Worker) =====

export type WorkerRequestType =
  | "INITIALIZE"
  | "START"
  | "PAUSE"
  | "RESUME"
  | "RESET"
  | "STEP"
  | "STOP"
  | "INSPECT"
  | "READ_MEMORY"
  | "READ_REGISTERS"
  | "SNAPSHOT"
  | "RESTORE"
  | "TERMINATE";

export interface WorkerRequestBase {
  id: string;
  type: WorkerRequestType;
}

export interface InitializeRequest extends WorkerRequestBase {
  type: "INITIALIZE";
  config: {
    ramKB: number;
    width: number;
    height: number;
    diskKB: number;
    firmwareBytes: Uint8Array;
    firmwareSymbols: [string, number][];
  };
}

export interface StartRequest extends WorkerRequestBase {
  type: "START";
  instructionBudget?: number;
}

export interface PauseRequest extends WorkerRequestBase {
  type: "PAUSE";
}

export interface ResumeRequest extends WorkerRequestBase {
  type: "RESUME";
  instructionBudget?: number;
}

export interface ResetRequest extends WorkerRequestBase {
  type: "RESET";
}

export interface StepRequest extends WorkerRequestBase {
  type: "STEP";
  count?: number;
}

export interface StopRequest extends WorkerRequestBase {
  type: "STOP";
}

export interface InspectRequest extends WorkerRequestBase {
  type: "INSPECT";
}

export interface ReadMemoryRequest extends WorkerRequestBase {
  type: "READ_MEMORY";
  address: number;
  length: number;
}

export interface ReadRegistersRequest extends WorkerRequestBase {
  type: "READ_REGISTERS";
}

export interface SnapshotRequest extends WorkerRequestBase {
  type: "SNAPSHOT";
  name?: string;
}

export interface RestoreRequest extends WorkerRequestBase {
  type: "RESTORE";
  snapshotData: CpuImageData;
}

export interface TerminateRequest extends WorkerRequestBase {
  type: "TERMINATE";
}

export type WorkerRequest =
  | InitializeRequest
  | StartRequest
  | PauseRequest
  | ResumeRequest
  | ResetRequest
  | StepRequest
  | StopRequest
  | InspectRequest
  | ReadMemoryRequest
  | ReadRegistersRequest
  | SnapshotRequest
  | RestoreRequest
  | TerminateRequest;

// ===== Response Types (Worker -> Main Thread) =====

export type WorkerResponseType =
  | "READY"
  | "STARTED"
  | "PAUSED"
  | "RESUMED"
  | "RESET"
  | "STOPPED"
  | "STEPPED"
  | "INSPECTED"
  | "MEMORY_READ"
  | "REGISTERS_READ"
  | "SNAPSHOT_CREATED"
  | "RESTORED"
  | "TERMINATED"
  | "FRAME"
  | "ERROR"
  | "HALTED"
  | "TRAP";

export interface WorkerResponseBase {
  id: string;
  type: WorkerResponseType;
  timestamp: number;
}

export interface ReadyResponse extends WorkerResponseBase {
  type: "READY";
}

export interface StartedResponse extends WorkerResponseBase {
  type: "STARTED";
}

export interface PausedResponse extends WorkerResponseBase {
  type: "PAUSED";
}

export interface ResumedResponse extends WorkerResponseBase {
  type: "RESUMED";
}

export interface ResetResponse extends WorkerResponseBase {
  type: "RESET";
}

export interface StoppedResponse extends WorkerResponseBase {
  type: "STOPPED";
}

export interface SteppedResponse extends WorkerResponseBase {
  type: "STEPPED";
  count: number;
}

export interface CpuStateData {
  pc: number;
  sp: number;
  cycles: number;
  halted: boolean;
  trap: string | null;
  registers: number[];
}

export interface InspectedResponse extends WorkerResponseBase {
  type: "INSPECTED";
  state: CpuStateData;
}

export interface MemoryReadResponse extends WorkerResponseBase {
  type: "MEMORY_READ";
  address: number;
  data: number[];
}

export interface RegistersReadResponse extends WorkerResponseBase {
  type: "REGISTERS_READ";
  registers: { index: number; name: string; value: number }[];
}

export interface CpuImageData {
  regs: number[];
  pc: number;
  ram: number[];
  disk: number[];
  cycles: number;
  halted: boolean;
  trap: string | null;
}

export interface SnapshotCreatedResponse extends WorkerResponseBase {
  type: "SNAPSHOT_CREATED";
  snapshotId: string;
  name: string;
  data: CpuImageData;
}

export interface RestoredResponse extends WorkerResponseBase {
  type: "RESTORED";
}

export interface TerminatedResponse extends WorkerResponseBase {
  type: "TERMINATED";
}

export interface FrameResponse extends WorkerResponseBase {
  type: "FRAME";
  framebuffer: Uint8ClampedArray;
  width: number;
  height: number;
  dirty: boolean;
}

export interface ErrorResponse extends WorkerResponseBase {
  type: "ERROR";
  error: string;
  code?: string;
}

export interface HaltedResponse extends WorkerResponseBase {
  type: "HALTED";
  reason: string;
}

export interface TrapResponse extends WorkerResponseBase {
  type: "TRAP";
  trap: string;
  pc: number;
}

export type WorkerResponse =
  | ReadyResponse
  | StartedResponse
  | PausedResponse
  | ResumedResponse
  | ResetResponse
  | StoppedResponse
  | SteppedResponse
  | InspectedResponse
  | MemoryReadResponse
  | RegistersReadResponse
  | SnapshotCreatedResponse
  | RestoredResponse
  | TerminatedResponse
  | FrameResponse
  | ErrorResponse
  | HaltedResponse
  | TrapResponse;

// ===== Worker Error Types =====

export class WorkerProtocolError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly requestId?: string
  ) {
    super(message);
    this.name = "WorkerProtocolError";
  }
}

export const WORKER_ERROR_CODES = {
  NOT_INITIALIZED: "NOT_INITIALIZED",
  ALREADY_RUNNING: "ALREADY_RUNNING",
  NOT_RUNNING: "NOT_RUNNING",
  INVALID_STATE: "INVALID_STATE",
  INVALID_MEMORY_RANGE: "INVALID_MEMORY_RANGE",
  SNAPSHOT_NOT_FOUND: "SNAPSHOT_NOT_FOUND",
  TERMINATED: "TERMINATED",
  TIMEOUT: "TIMEOUT",
} as const;
