// AI VM Tool Executor - Executes AI tools with permission boundaries
//
// Connects AI tool calls to the OMNIEMU VM bridge with:
// - Capability enforcement
// - Approval gates for state-changing operations
// - Actual emulator data (no fabricated results)

import {
  type VmToolSchema,
  getToolById,
} from "./vm-tool-schemas.ts";

// ===== Local Bridge Interface =====
// Mirrors VmBridge from NOVA plugin context to avoid cross-package imports

export interface VmMachineInfo {
  id: string;
  name: string;
  status: "stopped" | "running" | "paused" | "halted" | "fault";
  ramKB: number;
  diskKB: number;
  width: number;
  height: number;
  pc: number;
  cycles: number;
  halted: boolean;
  trap: string | null;
}

export interface VmRegisterInfo {
  index: number;
  name: string;
  value: number;
}

export interface VmSnapshotInfo {
  id: string;
  machineId: string;
  name: string;
  timestamp: number;
}

export interface VmDiskFile {
  name: string;
  size: number;
}

export interface VmBridge {
  listMachines: () => Promise<VmMachineInfo[]>;
  getMachine: (id: string) => Promise<VmMachineInfo | null>;
  getRegisters: (machineId: string) => Promise<VmRegisterInfo[]>;
  readMemory: (machineId: string, address: number, length: number) => Promise<number[]>;
  listDisk: (machineId: string) => Promise<VmDiskFile[]>;
  listSnapshots: (machineId: string) => Promise<VmSnapshotInfo[]>;
  createMachine: (config: { name: string; ramKB: number; diskKB: number }) => Promise<VmMachineInfo>;
  deleteMachine: (id: string) => Promise<{ ok: boolean }>;
  powerOn: (id: string) => Promise<{ ok: boolean }>;
  powerOff: (id: string) => Promise<{ ok: boolean }>;
  reset: (id: string) => Promise<{ ok: boolean }>;
  pause: (id: string) => Promise<{ ok: boolean }>;
  resume: (id: string) => Promise<{ ok: boolean }>;
  createSnapshot: (machineId: string, name: string) => Promise<VmSnapshotInfo>;
  deleteSnapshot: (snapshotId: string) => Promise<{ ok: boolean }>;
  restoreSnapshot: (snapshotId: string) => Promise<{ ok: boolean; error?: string }>;
}

// ===== Tool Execution Result =====

export interface VmToolResult {
  success: boolean;
  toolId: string;
  // Actual data from emulator (never fabricated)
  data?: unknown;
  // AI-generated content (clearly marked as such)
  aiContent?: string;
  // Error information
  error?: string;
  // Whether user approval was required
  requiredApproval?: boolean;
  // Approval granted
  approved?: boolean;
}

// ===== Approval Callback =====

export type ApprovalCallback = (
  tool: VmToolSchema,
  args: Record<string, unknown>
) => Promise<boolean>;

// ===== AI Generation Callback =====

export type AiGenerationCallback = (
  prompt: string,
  context?: Record<string, unknown>
) => Promise<string>;

// ===== Tool Executor =====

export class VmToolExecutor {
  constructor(
    private readonly vmBridge: VmBridge,
    private readonly options: {
      requestApproval?: ApprovalCallback;
      generateAi?: AiGenerationCallback;
    } = {}
  ) {}

  /**
   * Execute a VM tool by ID with given arguments.
   * Enforces capability boundaries and approval requirements.
   */
  async execute(
    toolId: string,
    args: Record<string, unknown>
  ): Promise<VmToolResult> {
    const tool = getToolById(toolId);
    if (!tool) {
      return {
        success: false,
        toolId,
        error: `Unknown tool: ${toolId}`,
      };
    }

    // Validate required arguments
    const missing = this.validateArgs(tool, args);
    if (missing.length > 0) {
      return {
        success: false,
        toolId,
        error: `Missing required arguments: ${missing.join(", ")}`,
      };
    }

    // State-changing operations require approval
    if (tool.isStateChanging) {
      if (!this.options.requestApproval) {
        return {
          success: false,
          toolId,
          error: "No approval callback configured for state-changing operation",
          requiredApproval: true,
        };
      }

      const approved = await this.options.requestApproval(tool, args);
      if (!approved) {
        return {
          success: false,
          toolId,
          error: "User denied approval for state-changing operation",
          requiredApproval: true,
          approved: false,
        };
      }
    }

    try {
      const data = await this.executeTool(tool, args);
      return {
        success: true,
        toolId,
        data,
        requiredApproval: tool.isStateChanging,
        approved: tool.isStateChanging ? true : undefined,
      };
    } catch (error) {
      return {
        success: false,
        toolId,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private validateArgs(tool: VmToolSchema, args: Record<string, unknown>): string[] {
    const required = tool.inputSchema.required ?? [];
    return required.filter((key) => args[key] === undefined || args[key] === null);
  }

  private async executeTool(
    tool: VmToolSchema,
    args: Record<string, unknown>
  ): Promise<unknown> {
    const machineId = args.machineId as string | undefined;

    switch (tool.id) {
      // ===== Inspection Tools =====
      case "vm.list_machines":
        return this.vmBridge.listMachines();

      case "vm.inspect_machine":
        if (!machineId) throw new Error("machineId required");
        return this.vmBridge.getMachine(machineId);

      // ===== Debugging Tools (Read-Only) =====
      case "vm.read_registers":
        if (!machineId) throw new Error("machineId required");
        return this.vmBridge.getRegisters(machineId);

      case "vm.read_memory": {
        if (!machineId) throw new Error("machineId required");
        const address = Number(args.address);
        const length = Math.min(Number(args.length), 4096);
        return this.vmBridge.readMemory(machineId, address, length);
      }

      case "vm.list_disk":
        if (!machineId) throw new Error("machineId required");
        return this.vmBridge.listDisk(machineId);

      case "vm.list_snapshots":
        if (!machineId) throw new Error("machineId required");
        return this.vmBridge.listSnapshots(machineId);

      // ===== Analysis Tools (AI-assisted) =====
      case "vm.analyze_assembly": {
        if (!this.options.generateAi) {
          throw new Error("AI generation not configured");
        }
        const source = String(args.source);
        const context = machineId
          ? { machineId, machine: await this.vmBridge.getMachine(machineId) }
          : {};
        const prompt = `Analyze this RV32 assembly code and explain what it does:\n\n${source}`;
        const aiContent = await this.options.generateAi(prompt, context);
        return { aiContent, source };
      }

      case "vm.explain_error": {
        if (!this.options.generateAi) {
          throw new Error("AI generation not configured");
        }
        if (!machineId) throw new Error("machineId required");
        const error = String(args.error);
        const pc = args.pc ? Number(args.pc) : undefined;
        // Get actual machine state for context
        const machine = await this.vmBridge.getMachine(machineId);
        const registers = await this.vmBridge.getRegisters(machineId);
        const prompt = `A virtual machine encountered an error: "${error}"${pc !== undefined ? ` at PC=0x${pc.toString(16)}` : ""}. Machine state: ${JSON.stringify(machine)}. Suggest debugging steps.`;
        const aiContent = await this.options.generateAi(prompt, {
          machineId,
          machine,
          registers: registers.slice(0, 10), // First 10 registers for context
        });
        return { aiContent, error, pc, machine };
      }

      case "vm.generate_assembly": {
        if (!this.options.generateAi) {
          throw new Error("AI generation not configured");
        }
        const description = String(args.description);
        const prompt = `Generate RV32I+M assembly code for the following task: ${description}. Use the Cinder monitor environment. Output only the assembly code.`;
        const aiContent = await this.options.generateAi(prompt, {
          machineId,
        });
        return { aiContent, description };
      }

      // ===== Lifecycle Tools (State-Changing) =====
      case "vm.create_snapshot": {
        if (!machineId) throw new Error("machineId required");
        const name = args.name ? String(args.name) : undefined;
        return this.vmBridge.createSnapshot(machineId, name ?? "");
      }

      case "vm.reset_machine": {
        if (!machineId) throw new Error("machineId required");
        return this.vmBridge.reset(machineId);
      }

      case "vm.restore_snapshot": {
        if (!machineId) throw new Error("machineId required");
        const snapshotId = String(args.snapshotId);
        // Verify the snapshot belongs to this machine
        const snapshots = await this.vmBridge.listSnapshots(machineId);
        const snapshot = snapshots.find((s) => s.id === snapshotId);
        if (!snapshot) {
          throw new Error(`Snapshot ${snapshotId} not found for machine ${machineId}`);
        }
        return this.vmBridge.restoreSnapshot(snapshotId);
      }

      default:
        throw new Error(`Tool not implemented: ${tool.id}`);
    }
  }
}

// ===== Factory =====

export function createVmToolExecutor(
  vmBridge: VmBridge,
  options?: {
    requestApproval?: ApprovalCallback;
    generateAi?: AiGenerationCallback;
  }
): VmToolExecutor {
  return new VmToolExecutor(vmBridge, options);
}
