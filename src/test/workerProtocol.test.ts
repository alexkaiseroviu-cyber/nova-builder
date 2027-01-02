import { describe, expect, it } from "vitest";
import {
  WORKER_ERROR_CODES,
  WorkerProtocolError,
  type WorkerRequest,
  type WorkerResponse,
} from "@nova/omniemu";
import {
  OmniWorkerError,
  WorkerInitializationError,
  WorkerTimeoutError,
  WorkerCrashError,
  isWorkerError,
  normalizeWorkerError,
} from "@nova/omniemu";

describe("Worker Protocol", () => {
  it("defines all request types", () => {
    const requests: WorkerRequest[] = [
      {
        id: "1",
        type: "INITIALIZE",
        config: {
          ramKB: 256,
          width: 320,
          height: 200,
          diskKB: 64,
          firmwareBytes: new Uint8Array([1, 2, 3]),
          firmwareSymbols: [["start", 0]],
        },
      },
      { id: "2", type: "START", instructionBudget: 1000 },
      { id: "3", type: "PAUSE" },
      { id: "4", type: "RESUME" },
      { id: "5", type: "RESET" },
      { id: "6", type: "STEP", count: 10 },
      { id: "7", type: "STOP" },
      { id: "8", type: "INSPECT" },
      { id: "9", type: "READ_MEMORY", address: 0, length: 16 },
      { id: "10", type: "READ_REGISTERS" },
      {
        id: "11",
        type: "SNAPSHOT",
        name: "test-snapshot",
      },
      {
        id: "12",
        type: "RESTORE",
        snapshotData: {
          regs: new Array(32).fill(0),
          pc: 0,
          ram: [],
          disk: [],
          cycles: 0,
          halted: false,
          trap: null,
        },
      },
      { id: "13", type: "TERMINATE" },
    ];

    expect(requests).toHaveLength(13);
    expect(requests[0]?.type).toBe("INITIALIZE");
    expect(requests[12]?.type).toBe("TERMINATE");
  });

  it("defines all response types", () => {
    const responses: WorkerResponse[] = [
      { id: "1", type: "READY", timestamp: Date.now() },
      { id: "2", type: "STARTED", timestamp: Date.now() },
      { id: "3", type: "PAUSED", timestamp: Date.now() },
      { id: "4", type: "RESUMED", timestamp: Date.now() },
      { id: "5", type: "RESET", timestamp: Date.now() },
      { id: "6", type: "STOPPED", timestamp: Date.now() },
      { id: "7", type: "STEPPED", timestamp: Date.now(), count: 10 },
      {
        id: "8",
        type: "INSPECTED",
        timestamp: Date.now(),
        state: {
          pc: 0,
          sp: 0,
          cycles: 0,
          halted: false,
          trap: null,
          registers: new Array(32).fill(0),
        },
      },
      { id: "9", type: "MEMORY_READ", timestamp: Date.now(), address: 0, data: [1, 2, 3] },
      {
        id: "10",
        type: "REGISTERS_READ",
        timestamp: Date.now(),
        registers: [{ index: 0, name: "zero", value: 0 }],
      },
      {
        id: "11",
        type: "SNAPSHOT_CREATED",
        timestamp: Date.now(),
        snapshotId: "snap-1",
        name: "test",
        data: {
          regs: [],
          pc: 0,
          ram: [],
          disk: [],
          cycles: 0,
          halted: false,
          trap: null,
        },
      },
      { id: "12", type: "RESTORED", timestamp: Date.now() },
      { id: "13", type: "TERMINATED", timestamp: Date.now() },
      {
        id: "14",
        type: "FRAME",
        timestamp: Date.now(),
        framebuffer: new Uint8ClampedArray(100),
        width: 320,
        height: 200,
        dirty: true,
      },
      { id: "15", type: "ERROR", timestamp: Date.now(), error: "test error" },
      { id: "16", type: "HALTED", timestamp: Date.now(), reason: "test" },
      { id: "17", type: "TRAP", timestamp: Date.now(), trap: "illegal opcode", pc: 0 },
    ];

    expect(responses).toHaveLength(17);
  });

  it("defines error codes", () => {
    expect(WORKER_ERROR_CODES.NOT_INITIALIZED).toBe("NOT_INITIALIZED");
    expect(WORKER_ERROR_CODES.ALREADY_RUNNING).toBe("ALREADY_RUNNING");
    expect(WORKER_ERROR_CODES.TIMEOUT).toBe("TIMEOUT");
  });
});

describe("Worker Errors", () => {
  it("creates WorkerProtocolError", () => {
    const error = new WorkerProtocolError("TEST_CODE", "Test message", "req-1");
    expect(error.code).toBe("TEST_CODE");
    expect(error.message).toBe("Test message");
    expect(error.requestId).toBe("req-1");
    expect(error.name).toBe("WorkerProtocolError");
  });

  it("creates OmniWorkerError hierarchy", () => {
    const initError = new WorkerInitializationError("Init failed");
    expect(initError.name).toBe("WorkerInitializationError");
    expect(initError.code).toBe(WORKER_ERROR_CODES.NOT_INITIALIZED);

    const timeoutError = new WorkerTimeoutError("Timed out");
    expect(timeoutError.name).toBe("WorkerTimeoutError");
    expect(timeoutError.code).toBe(WORKER_ERROR_CODES.TIMEOUT);

    const crashError = new WorkerCrashError("Crashed");
    expect(crashError.name).toBe("WorkerCrashError");
    expect(crashError.code).toBe("WORKER_CRASHED");
  });

  it("identifies worker errors", () => {
    const workerError = new OmniWorkerError("TEST", "test");
    expect(isWorkerError(workerError)).toBe(true);
    expect(isWorkerError(new Error("not worker"))).toBe(false);
  });

  it("normalizes unknown errors", () => {
    const normalized = normalizeWorkerError(new Error("test error"));
    expect(isWorkerError(normalized)).toBe(true);
    expect(normalized.message).toBe("test error");

    const normalizedString = normalizeWorkerError("string error");
    expect(isWorkerError(normalizedString)).toBe(true);
    expect(normalizedString.message).toBe("string error");
  });
});
