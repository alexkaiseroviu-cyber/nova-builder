// OMNIEMU Web Worker - CPU execution isolation
//
// Runs the RV32I+M interpreter off the main UI thread.
// Communicates via typed message protocol.

import { Cpu, type CpuImage } from "../omni/cpu.ts";
import { getFirmware } from "../omni/firmware.ts";
import {
  type WorkerRequest,
  type WorkerResponse,
  WORKER_ERROR_CODES,
} from "./worker-protocol.ts";

// ===== Worker State =====

let cpu: Cpu | null = null;
let running = false;
let instructionBudget = 50_000;
let frameCount = 0;
let lastFrameTime = 0;
const FRAME_INTERVAL = 16; // ~60fps
const REGISTER_NAMES = [
  "zero", "ra", "sp", "gp", "tp", "t0", "t1", "t2",
  "s0", "s1", "a0", "a1", "a2", "a3", "a4", "a5",
  "a6", "a7", "s2", "s3", "s4", "s5", "s6", "s7",
  "s8", "s9", "s10", "s11", "t3", "t4", "t5", "t6",
];

// ===== Helpers =====

function postResponse(response: WorkerResponse): void {
  self.postMessage(response);
}

function postError(id: string, error: string, code?: string): void {
  postResponse({
    id,
    type: "ERROR",
    timestamp: Date.now(),
    error,
    ...(code ? { code } : {}),
  });
}

function getCpuState() {
  if (!cpu) return null;
  return {
    pc: cpu.pc,
    sp: cpu.reg[2],
    cycles: cpu.cycles,
    halted: cpu.halted,
    trap: cpu.trap,
    registers: Array.from(cpu.reg),
  };
}

// ===== Execution Loop =====

function executeBatch(budget: number): { executed: number; halted: boolean; trap: string | null } {
  if (!cpu) return { executed: 0, halted: true, trap: "CPU not initialized" };

  const executed = cpu.run(budget);

  return {
    executed,
    halted: cpu.halted,
    trap: cpu.trap,
  };
}

function maybePostFrame(): void {
  if (!cpu) return;
  const now = Date.now();
  if (now - lastFrameTime < FRAME_INTERVAL && !cpu.fbDirty) return;

  lastFrameTime = now;
  frameCount++;

  // Copy framebuffer for transfer
  const fbCopy = new Uint8ClampedArray(cpu.fb);
  cpu.fbDirty = false;

  postResponse({
    id: `frame-${frameCount}`,
    type: "FRAME",
    timestamp: now,
    framebuffer: fbCopy,
    width: cpu.width,
    height: cpu.height,
    dirty: true,
  });
}

function runExecutionLoop(): void {
  if (!running || !cpu) return;

  const result = executeBatch(instructionBudget);

  if (result.trap) {
    running = false;
    postResponse({
      id: `trap-${Date.now()}`,
      type: "TRAP",
      timestamp: Date.now(),
      trap: result.trap,
      pc: cpu.pc,
    });
    return;
  }

  if (result.halted) {
    running = false;
    postResponse({
      id: `halted-${Date.now()}`,
      type: "HALTED",
      timestamp: Date.now(),
      reason: "CPU halted",
    });
    return;
  }

  maybePostFrame();

  // Continue execution in next tick
  setTimeout(runExecutionLoop, 0);
}

// ===== Message Handler =====

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;

  try {
    switch (request.type) {
      case "INITIALIZE": {
        const { config } = request;
        const firmware = {
          bytes: config.firmwareBytes,
          symbols: new Map(config.firmwareSymbols),
        };
        const disk = new Uint8Array(config.diskKB * 1024);
        cpu = new Cpu({
          ramKB: config.ramKB,
          width: config.width,
          height: config.height,
          disk,
          firmware,
        });
        postResponse({
          id: request.id,
          type: "READY",
          timestamp: Date.now(),
        });
        break;
      }

      case "START": {
        if (!cpu) {
          postError(request.id, "CPU not initialized", WORKER_ERROR_CODES.NOT_INITIALIZED);
          break;
        }
        if (running) {
          postError(request.id, "CPU already running", WORKER_ERROR_CODES.ALREADY_RUNNING);
          break;
        }
        running = true;
        if (request.instructionBudget) {
          instructionBudget = request.instructionBudget;
        }
        postResponse({
          id: request.id,
          type: "STARTED",
          timestamp: Date.now(),
        });
        runExecutionLoop();
        break;
      }

      case "PAUSE": {
        running = false;
        postResponse({
          id: request.id,
          type: "PAUSED",
          timestamp: Date.now(),
        });
        break;
      }

      case "RESUME": {
        if (!cpu) {
          postError(request.id, "CPU not initialized", WORKER_ERROR_CODES.NOT_INITIALIZED);
          break;
        }
        if (running) {
          postError(request.id, "CPU already running", WORKER_ERROR_CODES.ALREADY_RUNNING);
          break;
        }
        running = true;
        if (request.instructionBudget) {
          instructionBudget = request.instructionBudget;
        }
        postResponse({
          id: request.id,
          type: "RESUMED",
          timestamp: Date.now(),
        });
        runExecutionLoop();
        break;
      }

      case "RESET": {
        if (!cpu) {
          postError(request.id, "CPU not initialized", WORKER_ERROR_CODES.NOT_INITIALIZED);
          break;
        }
        running = false;
        const firmware = getFirmware();
        cpu = new Cpu({
          ramKB: cpu.ram.length / 1024,
          width: cpu.width,
          height: cpu.height,
          disk: cpu.disk,
          firmware,
        });
        postResponse({
          id: request.id,
          type: "RESET",
          timestamp: Date.now(),
        });
        break;
      }

      case "STEP": {
        if (!cpu) {
          postError(request.id, "CPU not initialized", WORKER_ERROR_CODES.NOT_INITIALIZED);
          break;
        }
        running = false;
        const count = request.count ?? 1;
        const result = executeBatch(count);
        postResponse({
          id: request.id,
          type: "STEPPED",
          timestamp: Date.now(),
          count: result.executed,
        });
        if (result.trap) {
          postResponse({
            id: `trap-${request.id}`,
            type: "TRAP",
            timestamp: Date.now(),
            trap: result.trap,
            pc: cpu.pc,
          });
        } else if (result.halted) {
          postResponse({
            id: `halted-${request.id}`,
            type: "HALTED",
            timestamp: Date.now(),
            reason: "CPU halted",
          });
        }
        break;
      }

      case "STOP": {
        running = false;
        postResponse({
          id: request.id,
          type: "STOPPED",
          timestamp: Date.now(),
        });
        break;
      }

      case "INSPECT": {
        const state = getCpuState();
        if (!state) {
          postError(request.id, "CPU not initialized", WORKER_ERROR_CODES.NOT_INITIALIZED);
          break;
        }
        postResponse({
          id: request.id,
          type: "INSPECTED",
          timestamp: Date.now(),
          state,
        });
        break;
      }

      case "READ_MEMORY": {
        if (!cpu) {
          postError(request.id, "CPU not initialized", WORKER_ERROR_CODES.NOT_INITIALIZED);
          break;
        }
        const { address, length } = request;
        if (address < 0 || address + length > cpu.ram.length) {
          postError(request.id, "Memory range out of bounds", WORKER_ERROR_CODES.INVALID_MEMORY_RANGE);
          break;
        }
        const data = Array.from(cpu.ram.slice(address, address + length));
        postResponse({
          id: request.id,
          type: "MEMORY_READ",
          timestamp: Date.now(),
          address,
          data,
        });
        break;
      }

      case "READ_REGISTERS": {
        if (!cpu) {
          postError(request.id, "CPU not initialized", WORKER_ERROR_CODES.NOT_INITIALIZED);
          break;
        }
        const registers = Array.from(cpu.reg, (value, index) => ({
          index,
          name: REGISTER_NAMES[index] ?? `x${index}`,
          value,
        }));
        postResponse({
          id: request.id,
          type: "REGISTERS_READ",
          timestamp: Date.now(),
          registers,
        });
        break;
      }

      case "SNAPSHOT": {
        if (!cpu) {
          postError(request.id, "CPU not initialized", WORKER_ERROR_CODES.NOT_INITIALIZED);
          break;
        }
        const image = cpu.capture();
        const snapshotId = `snap-${Date.now()}`;
        // Convert CpuImage to serializable format
        const data = {
          regs: image.regs,
          pc: image.pc,
          ram: Array.from(image.ram),
          disk: Array.from(image.disk),
          cycles: image.cycles,
          halted: image.halted,
          trap: image.trap,
        };
        postResponse({
          id: request.id,
          type: "SNAPSHOT_CREATED",
          timestamp: Date.now(),
          snapshotId,
          name: request.name ?? snapshotId,
          data,
        });
        break;
      }

      case "RESTORE": {
        if (!cpu) {
          postError(request.id, "CPU not initialized", WORKER_ERROR_CODES.NOT_INITIALIZED);
          break;
        }
        running = false;
        const data = request.snapshotData;
        // Reconstruct CpuImage from serialized data
        const image: CpuImage = {
          regs: data.regs,
          pc: data.pc,
          ram: new Uint8Array(data.ram),
          fb: new Uint8Array(cpu.fb),
          disk: new Uint8Array(data.disk),
          kbd: [],
          mouseX: 0,
          mouseY: 0,
          mouseBtn: 0,
          cycles: data.cycles,
          halted: data.halted,
          trap: data.trap,
          elapsed: 0,
          width: cpu.width,
          height: cpu.height,
        };
        cpu.restore(image);
        postResponse({
          id: request.id,
          type: "RESTORED",
          timestamp: Date.now(),
        });
        break;
      }

      case "TERMINATE": {
        running = false;
        cpu = null;
        postResponse({
          id: request.id,
          type: "TERMINATED",
          timestamp: Date.now(),
        });
        self.close();
        break;
      }
    }
  } catch (error) {
    postError(
      request.id,
      error instanceof Error ? error.message : String(error),
      "INTERNAL_ERROR"
    );
  }
};

// Signal worker is ready
postResponse({
  id: "worker-ready",
  type: "READY",
  timestamp: Date.now(),
});
