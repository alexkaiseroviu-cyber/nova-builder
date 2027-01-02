// Worker Manager - Main thread interface to OMNIEMU Web Worker
//
// Manages worker lifecycle, request/response correlation,
// and provides a clean API for CPU execution.

import type {
  WorkerRequest,
  WorkerResponse,
  CpuStateData,
  CpuImageData,
} from "./worker-protocol.ts";
import {
  OmniWorkerError,
  WorkerCrashError,
  WorkerInitializationError,
  WorkerTimeoutError,
} from "./worker-errors.ts";

interface PendingRequest {
  resolve: (response: WorkerResponse) => void;
  reject: (error: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
}

export interface WorkerManagerOptions {
  requestTimeout?: number;
  onFrame?: (framebuffer: Uint8ClampedArray, width: number, height: number) => void;
  onHalted?: (reason: string) => void;
  onTrap?: (trap: string, pc: number) => void;
  onError?: (error: OmniWorkerError) => void;
  onCrash?: (error: WorkerCrashError) => void;
}

export class OmniWorkerManager {
  private worker: Worker | null = null;
  private pending = new Map<string, PendingRequest>();
  private requestIdCounter = 0;
  private initialized = false;
  private terminated = false;
  private running = false;
  private options: WorkerManagerOptions;

  constructor(options: WorkerManagerOptions = {}) {
    this.options = options;
  }

  private generateRequestId(): string {
    return `req-${++this.requestIdCounter}-${Date.now()}`;
  }

  async initialize(config: {
    ramKB: number;
    width: number;
    height: number;
    diskKB: number;
    firmwareBytes: Uint8Array;
    firmwareSymbols: [string, number][];
  }): Promise<void> {
    if (this.terminated) {
      throw new WorkerInitializationError("Worker manager has been terminated");
    }
    if (this.initialized) {
      throw new OmniWorkerError("ALREADY_INITIALIZED", "Worker already initialized");
    }

    return new Promise((resolve, reject) => {
      try {
        // Create worker from the worker script
        this.worker = new Worker(
          new URL("./omni.worker.ts", import.meta.url),
          { type: "module" }
        );
      } catch (error) {
        reject(new WorkerInitializationError("Failed to create worker", error));
        return;
      }

      this.worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        this.handleMessage(event.data);
      };

      this.worker.onerror = (event: ErrorEvent) => {
        const error = new WorkerCrashError(
          event.message || "Worker crashed",
          event
        );
        this.handleCrash(error);
      };

      this.worker.onmessageerror = () => {
        const error = new OmniWorkerError(
          "MESSAGE_ERROR",
          "Failed to deserialize worker message"
        );
        this.options.onError?.(error);
      };

      // Send initialize request
      const requestId = this.generateRequestId();
      const request: WorkerRequest = {
        id: requestId,
        type: "INITIALIZE",
        config,
      };

      const timeout = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new WorkerTimeoutError("Worker initialization timed out"));
      }, this.options.requestTimeout ?? 5000);

      this.pending.set(requestId, {
        resolve: () => {
          clearTimeout(timeout);
          this.initialized = true;
          resolve();
        },
        reject: (error) => {
          clearTimeout(timeout);
          reject(error);
        },
        timeout,
      });

      this.worker.postMessage(request);
    });
  }

  private handleMessage(response: WorkerResponse): void {
    // Update running state based on response type
    if (response.type === "STARTED" || response.type === "RESUMED") {
      this.running = true;
    } else if (
      response.type === "PAUSED" ||
      response.type === "STOPPED" ||
      response.type === "HALTED" ||
      response.type === "TRAP" ||
      response.type === "TERMINATED" ||
      response.type === "RESET"
    ) {
      this.running = false;
    }

    // Handle unsolicited messages (frames, halted, trap)
    if (response.type === "FRAME") {
      this.options.onFrame?.(response.framebuffer, response.width, response.height);
      return;
    }
    if (response.type === "HALTED") {
      this.options.onHalted?.(response.reason);
      return;
    }
    if (response.type === "TRAP") {
      this.options.onTrap?.(response.trap, response.pc);
      return;
    }
    if (response.type === "ERROR" && !response.id.startsWith("req-")) {
      this.options.onError?.(
        new OmniWorkerError(response.code ?? "UNKNOWN", response.error)
      );
      return;
    }

    // Handle correlated responses
    const pending = this.pending.get(response.id);
    if (!pending) return;

    this.pending.delete(response.id);
    clearTimeout(pending.timeout);

    if (response.type === "ERROR") {
      pending.reject(
        new OmniWorkerError(response.code ?? "UNKNOWN", response.error)
      );
    } else {
      pending.resolve(response);
    }
  }

  private handleCrash(error: WorkerCrashError): void {
    // Reject all pending requests
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timeout);
      pending.reject(error);
      this.pending.delete(id);
    }
    this.initialized = false;
    this.running = false;
    this.worker = null;
    this.options.onCrash?.(error);
  }

  private async sendRequest(
    type: WorkerRequest["type"],
    extra?: Partial<WorkerRequest>
  ): Promise<WorkerResponse> {
    if (!this.worker || !this.initialized) {
      throw new OmniWorkerError("NOT_INITIALIZED", "Worker not initialized");
    }
    if (this.terminated) {
      throw new OmniWorkerError("TERMINATED", "Worker manager terminated");
    }

    const requestId = this.generateRequestId();
    const request = { id: requestId, type, ...extra } as WorkerRequest;

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new WorkerTimeoutError(`Request ${type} timed out`));
      }, this.options.requestTimeout ?? 5000);

      this.pending.set(requestId, { resolve, reject, timeout });
      this.worker!.postMessage(request);
    });
  }

  async start(instructionBudget?: number): Promise<void> {
    await this.sendRequest("START", { instructionBudget });
  }

  async pause(): Promise<void> {
    await this.sendRequest("PAUSE");
  }

  async resume(instructionBudget?: number): Promise<void> {
    await this.sendRequest("RESUME", { instructionBudget });
  }

  async reset(): Promise<void> {
    await this.sendRequest("RESET");
  }

  async step(count?: number): Promise<number> {
    const response = await this.sendRequest("STEP", { count });
    if (response.type === "STEPPED") return response.count;
    return 0;
  }

  async stop(): Promise<void> {
    await this.sendRequest("STOP");
  }

  async inspect(): Promise<CpuStateData> {
    const response = await this.sendRequest("INSPECT");
    if (response.type === "INSPECTED") return response.state;
    throw new OmniWorkerError("UNEXPECTED_RESPONSE", "Expected INSPECTED response");
  }

  async readMemory(address: number, length: number): Promise<number[]> {
    const response = await this.sendRequest("READ_MEMORY", { address, length });
    if (response.type === "MEMORY_READ") return response.data;
    throw new OmniWorkerError("UNEXPECTED_RESPONSE", "Expected MEMORY_READ response");
  }

  async readRegisters(): Promise<{ index: number; name: string; value: number }[]> {
    const response = await this.sendRequest("READ_REGISTERS");
    if (response.type === "REGISTERS_READ") return response.registers;
    throw new OmniWorkerError("UNEXPECTED_RESPONSE", "Expected REGISTERS_READ response");
  }

  async snapshot(name?: string): Promise<{ snapshotId: string; name: string; data: CpuImageData }> {
    const response = await this.sendRequest("SNAPSHOT", { name });
    if (response.type === "SNAPSHOT_CREATED") {
      return {
        snapshotId: response.snapshotId,
        name: response.name,
        data: response.data,
      };
    }
    throw new OmniWorkerError("UNEXPECTED_RESPONSE", "Expected SNAPSHOT_CREATED response");
  }

  async restore(snapshotData: CpuImageData): Promise<void> {
    await this.sendRequest("RESTORE", { snapshotData });
  }

  async terminate(): Promise<void> {
    if (this.terminated) return;

    try {
      if (this.worker && this.initialized) {
        await this.sendRequest("TERMINATE");
      }
    } catch {
      // Ignore errors during termination
    }

    this.terminated = true;
    this.initialized = false;
    this.running = false;

    // Reject all pending requests
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timeout);
      pending.reject(new OmniWorkerError("TERMINATED", "Worker manager terminated"));
      this.pending.delete(id);
    }

    this.worker?.terminate();
    this.worker = null;
  }

  get isInitialized(): boolean {
    return this.initialized && !this.terminated;
  }

  get isRunning(): boolean {
    return this.running && this.initialized && !this.terminated;
  }
}
