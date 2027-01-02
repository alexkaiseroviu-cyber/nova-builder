// Worker Machine Adapter - Executes a single OMNIEMU machine in a Web Worker
//
// Provides a worker-backed execution path for a single machine while
// maintaining compatibility with the existing Lab API.

import { OmniWorkerManager } from "../worker/worker-manager.ts";
import { getFirmware } from "../omni/firmware.ts";
import {
  OmniWorkerError,
  WorkerCrashError,
} from "../worker/worker-errors.ts";

export type WorkerMachineStatus = "stopped" | "starting" | "running" | "paused" | "halted" | "fault" | "error";

export interface WorkerMachineState {
  status: WorkerMachineStatus;
  pc: number;
  sp: number;
  cycles: number;
  halted: boolean;
  trap: string | null;
  mips: number;
  error: string | null;
}

export interface WorkerMachineOptions {
  ramKB: number;
  width: number;
  height: number;
  diskKB: number;
  onFrame?: (framebuffer: Uint8ClampedArray, width: number, height: number) => void;
  onStateChange?: (state: WorkerMachineState) => void;
  onError?: (error: Error) => void;
}

export class WorkerMachine {
  private manager: OmniWorkerManager;
  private state: WorkerMachineState = {
    status: "stopped",
    pc: 0,
    sp: 0,
    cycles: 0,
    halted: true,
    trap: null,
    mips: 0,
    error: null,
  };
  private lastCycles = 0;
  private lastStatsTime = 0;
  private options: WorkerMachineOptions;
  private initialized = false;

  constructor(options: WorkerMachineOptions) {
    this.options = options;
    this.manager = new OmniWorkerManager({
      onFrame: (fb, w, h) => this.options.onFrame?.(fb, w, h),
      onHalted: (reason) => this.handleHalted(reason),
      onTrap: (trap, pc) => this.handleTrap(trap, pc),
      onError: (error) => this.handleError(error),
      onCrash: (error) => this.handleCrash(error),
    });
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;

    const firmware = getFirmware();
    this.setStatus("starting");

    try {
      await this.manager.initialize({
        ramKB: this.options.ramKB,
        width: this.options.width,
        height: this.options.height,
        diskKB: this.options.diskKB,
        firmwareBytes: firmware.bytes,
        firmwareSymbols: Array.from(firmware.symbols.entries()),
      });
      this.initialized = true;
      this.setStatus("stopped");
      await this.refreshState();
    } catch (error) {
      this.setStatus("error");
      this.state.error = error instanceof Error ? error.message : String(error);
      this.options.onError?.(error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
  }

  async powerOn(instructionBudget?: number): Promise<void> {
    if (!this.initialized) await this.initialize();
    this.setStatus("running");
    await this.manager.start(instructionBudget);
  }

  async powerOff(): Promise<void> {
    await this.manager.stop();
    this.setStatus("stopped");
  }

  async pause(): Promise<void> {
    await this.manager.pause();
    this.setStatus("paused");
  }

  async resume(instructionBudget?: number): Promise<void> {
    this.setStatus("running");
    await this.manager.resume(instructionBudget);
  }

  async reset(): Promise<void> {
    await this.manager.reset();
    this.setStatus("stopped");
    await this.refreshState();
  }

  async step(count?: number): Promise<void> {
    await this.manager.step(count);
    await this.refreshState();
  }

  async inspect(): Promise<WorkerMachineState> {
    const cpuState = await this.manager.inspect();
    this.updateFromCpuState(cpuState);
    return this.state;
  }

  async readRegisters(): Promise<{ index: number; name: string; value: number }[]> {
    return this.manager.readRegisters();
  }

  async readMemory(address: number, length: number): Promise<number[]> {
    return this.manager.readMemory(address, length);
  }

  async snapshot(name?: string): Promise<{ snapshotId: string; data: unknown }> {
    const result = await this.manager.snapshot(name);
    return { snapshotId: result.snapshotId, data: result.data };
  }

  async restore(snapshotData: Parameters<OmniWorkerManager["restore"]>[0]): Promise<void> {
    await this.manager.restore(snapshotData);
    await this.refreshState();
  }

  async terminate(): Promise<void> {
    await this.manager.terminate();
    this.initialized = false;
    this.setStatus("stopped");
  }

  getStatus(): WorkerMachineState {
    return { ...this.state };
  }

  get isInitialized(): boolean {
    return this.initialized;
  }

  // ===== Private Helpers =====

  private setStatus(status: WorkerMachineStatus): void {
    this.state.status = status;
    this.options.onStateChange?.(this.getStatus());
  }

  private async refreshState(): Promise<void> {
    try {
      const cpuState = await this.manager.inspect();
      this.updateFromCpuState(cpuState);
    } catch {
      // Ignore inspection errors
    }
  }

  private updateFromCpuState(cpuState: {
    pc: number;
    sp: number;
    cycles: number;
    halted: boolean;
    trap: string | null;
  }): void {
    const now = Date.now();
    const dt = now - this.lastStatsTime;
    if (dt > 0 && this.lastStatsTime > 0) {
      this.state.mips = (cpuState.cycles - this.lastCycles) / dt / 1000;
    }
    this.lastCycles = cpuState.cycles;
    this.lastStatsTime = now;

    this.state.pc = cpuState.pc;
    this.state.sp = cpuState.sp;
    this.state.cycles = cpuState.cycles;
    this.state.halted = cpuState.halted;
    this.state.trap = cpuState.trap;

    if (cpuState.trap) {
      this.setStatus("fault");
      this.state.error = cpuState.trap;
    } else if (cpuState.halted && this.state.status === "running") {
      this.setStatus("halted");
    }

    this.options.onStateChange?.(this.getStatus());
  }

  private handleHalted(reason: string): void {
    this.setStatus("halted");
    this.state.error = reason;
  }

  private handleTrap(trap: string, _pc: number): void {
    this.setStatus("fault");
    this.state.trap = trap;
    this.state.error = trap;
  }

  private handleError(error: OmniWorkerError): void {
    this.setStatus("error");
    this.state.error = error.message;
    this.options.onError?.(error);
  }

  private handleCrash(error: WorkerCrashError): void {
    this.setStatus("error");
    this.state.error = `Worker crashed: ${error.message}`;
    this.initialized = false;
    this.options.onError?.(error);
  }
}

// ===== Factory =====

export function createWorkerMachine(options: WorkerMachineOptions): WorkerMachine {
  return new WorkerMachine(options);
}
