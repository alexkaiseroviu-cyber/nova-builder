import { describe, expect, it, vi } from "vitest";
import {
  VM_TOOL_REGISTRY,
  getToolById,
  getToolsByCategory,
  getReadOnlyTools,
  getStateChangingTools,
  VmToolExecutor,
  type VmBridge,
} from "@nova/omniemu";

// Mock VM Bridge
const createMockBridge = (): VmBridge => ({
  listMachines: vi.fn().mockResolvedValue([
    {
      id: "machine-1",
      name: "Test Machine",
      status: "running",
      ramKB: 256,
      diskKB: 64,
      width: 320,
      height: 200,
      pc: 0x80000000,
      cycles: 1000,
      halted: false,
      trap: null,
    },
  ]),
  getMachine: vi.fn().mockResolvedValue({
    id: "machine-1",
    name: "Test Machine",
    status: "running",
    ramKB: 256,
    diskKB: 64,
    width: 320,
    height: 200,
    pc: 0x80000000,
    cycles: 1000,
    halted: false,
    trap: null,
  }),
  getRegisters: vi.fn().mockResolvedValue(
    Array.from({ length: 32 }, (_, i) => ({ index: i, name: `x${i}`, value: i * 10 }))
  ),
  readMemory: vi.fn().mockResolvedValue([1, 2, 3, 4]),
  listDisk: vi.fn().mockResolvedValue([{ name: "test.txt", size: 100 }]),
  listSnapshots: vi.fn().mockResolvedValue([
    { id: "snap-1", machineId: "machine-1", name: "test snap", timestamp: Date.now() },
  ]),
  createMachine: vi.fn().mockResolvedValue({
    id: "machine-2",
    name: "New Machine",
    status: "stopped",
    ramKB: 256,
    diskKB: 64,
    width: 320,
    height: 200,
    pc: 0,
    cycles: 0,
    halted: true,
    trap: null,
  }),
  deleteMachine: vi.fn().mockResolvedValue({ ok: true }),
  powerOn: vi.fn().mockResolvedValue({ ok: true }),
  powerOff: vi.fn().mockResolvedValue({ ok: true }),
  reset: vi.fn().mockResolvedValue({ ok: true }),
  pause: vi.fn().mockResolvedValue({ ok: true }),
  resume: vi.fn().mockResolvedValue({ ok: true }),
  createSnapshot: vi.fn().mockResolvedValue({
    id: "snap-2",
    machineId: "machine-1",
    name: "new snap",
    timestamp: Date.now(),
  }),
  deleteSnapshot: vi.fn().mockResolvedValue({ ok: true }),
  restoreSnapshot: vi.fn().mockResolvedValue({ ok: true }),
});

describe("VM Tool Schemas", () => {
  it("has all expected tools registered", () => {
    expect(VM_TOOL_REGISTRY.length).toBeGreaterThanOrEqual(12);
    expect(getToolById("vm.list_machines")).toBeDefined();
    expect(getToolById("vm.read_registers")).toBeDefined();
    expect(getToolById("vm.read_memory")).toBeDefined();
  });

  it("separates read-only and state-changing tools", () => {
    const readOnly = getReadOnlyTools();
    const stateChanging = getStateChangingTools();

    expect(readOnly.length).toBeGreaterThan(0);
    expect(stateChanging.length).toBeGreaterThan(0);
    expect(readOnly.every((t) => !t.isStateChanging)).toBe(true);
    expect(stateChanging.every((t) => t.isStateChanging)).toBe(true);
  });

  it("categorizes tools correctly", () => {
    const inspection = getToolsByCategory("inspection");
    const debugging = getToolsByCategory("debugging");
    const lifecycle = getToolsByCategory("lifecycle");

    expect(inspection.length).toBeGreaterThan(0);
    expect(debugging.length).toBeGreaterThan(0);
    expect(lifecycle.length).toBeGreaterThan(0);
  });
});

describe("VmToolExecutor", () => {
  it("executes read-only tools without approval", async () => {
    const bridge = createMockBridge();
    const executor = new VmToolExecutor(bridge);

    const result = await executor.execute("vm.list_machines", {});

    expect(result.success).toBe(true);
    expect(result.data).toHaveLength(1);
    expect(result.requiredApproval).toBe(false);
  });

  it("executes register read tool", async () => {
    const bridge = createMockBridge();
    const executor = new VmToolExecutor(bridge);

    const result = await executor.execute("vm.read_registers", { machineId: "machine-1" });

    expect(result.success).toBe(true);
    expect(result.data).toHaveLength(32);
  });

  it("requires approval for state-changing tools", async () => {
    const bridge = createMockBridge();
    const requestApproval = vi.fn().mockResolvedValue(false);
    const executor = new VmToolExecutor(bridge, { requestApproval });

    const result = await executor.execute("vm.reset_machine", { machineId: "machine-1" });

    expect(result.success).toBe(false);
    expect(result.requiredApproval).toBe(true);
    expect(result.approved).toBe(false);
    expect(requestApproval).toHaveBeenCalled();
  });

  it("executes state-changing tools when approved", async () => {
    const bridge = createMockBridge();
    const requestApproval = vi.fn().mockResolvedValue(true);
    const executor = new VmToolExecutor(bridge, { requestApproval });

    const result = await executor.execute("vm.reset_machine", { machineId: "machine-1" });

    expect(result.success).toBe(true);
    expect(result.approved).toBe(true);
    expect(bridge.reset).toHaveBeenCalledWith("machine-1");
  });

  it("validates required arguments", async () => {
    const bridge = createMockBridge();
    const executor = new VmToolExecutor(bridge);

    const result = await executor.execute("vm.read_registers", {});

    expect(result.success).toBe(false);
    expect(result.error).toContain("machineId");
  });

  it("returns error for unknown tools", async () => {
    const bridge = createMockBridge();
    const executor = new VmToolExecutor(bridge);

    const result = await executor.execute("vm.unknown_tool", {});

    expect(result.success).toBe(false);
    expect(result.error).toContain("Unknown tool");
  });

  it("uses AI generation for analysis tools", async () => {
    const bridge = createMockBridge();
    const generateAi = vi.fn().mockResolvedValue("This assembly does X and Y");
    const executor = new VmToolExecutor(bridge, { generateAi });

    const result = await executor.execute("vm.analyze_assembly", {
      source: "li a0, 10\nli a1, 20\nadd a0, a0, a1",
    });

    expect(result.success).toBe(true);
    expect(generateAi).toHaveBeenCalled();
    expect(result.data).toHaveProperty("aiContent");
  });
});
