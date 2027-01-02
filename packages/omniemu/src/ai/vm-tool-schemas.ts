// AI VM Tool Schemas - Typed interfaces for AI-assisted VM inspection and debugging

// ===== Tool Categories =====

export type VmToolCategory =
  | "inspection"   // Read-only: list machines, inspect status
  | "debugging"    // Read-only: registers, memory, disk, snapshots
  | "analysis"     // AI-assisted: analyze assembly, explain errors
  | "generation"   // AI-assisted: generate assembly
  | "lifecycle";   // State-changing: requires approval

// ===== Tool Definitions =====

export interface VmToolSchema {
  id: string;
  name: string;
  description: string;
  category: VmToolCategory;
  // Capability required (maps to plugin SDK capabilities)
  requiredCapability: string;
  // Whether this operation changes state (requires user approval)
  isStateChanging: boolean;
  // Input schema (JSON Schema-like)
  inputSchema: {
    type: "object";
    properties: Record<string, {
      type: "string" | "number" | "boolean" | "array";
      description: string;
      required?: boolean;
      enum?: string[];
    }>;
    required?: string[];
  };
  // Output description
  outputDescription: string;
}

// ===== Read-Only Inspection Tools =====

export const VM_TOOL_LIST_MACHINES: VmToolSchema = {
  id: "vm.list_machines",
  name: "List Virtual Machines",
  description: "List all OMNIEMU virtual machines with their status, configuration, and execution state.",
  category: "inspection",
  requiredCapability: "vm.machines.read",
  isStateChanging: false,
  inputSchema: {
    type: "object",
    properties: {},
  },
  outputDescription: "Array of machine info: id, name, status, ramKB, diskKB, pc, cycles, halted, trap",
};

export const VM_TOOL_INSPECT_MACHINE: VmToolSchema = {
  id: "vm.inspect_machine",
  name: "Inspect Machine",
  description: "Get detailed information about a specific virtual machine including CPU state.",
  category: "inspection",
  requiredCapability: "vm.machine.read",
  isStateChanging: false,
  inputSchema: {
    type: "object",
    properties: {
      machineId: {
        type: "string",
        description: "The ID of the virtual machine to inspect",
        required: true,
      },
    },
    required: ["machineId"],
  },
  outputDescription: "Machine details including PC, SP, cycles, registers summary, halted/trap status",
};

export const VM_TOOL_READ_REGISTERS: VmToolSchema = {
  id: "vm.read_registers",
  name: "Read CPU Registers",
  description: "Read all 32 CPU registers (x0-x31) with their names and values.",
  category: "debugging",
  requiredCapability: "vm.registers.read",
  isStateChanging: false,
  inputSchema: {
    type: "object",
    properties: {
      machineId: {
        type: "string",
        description: "The ID of the virtual machine",
        required: true,
      },
    },
    required: ["machineId"],
  },
  outputDescription: "Array of {index, name, value} for all 32 registers",
};

export const VM_TOOL_READ_MEMORY: VmToolSchema = {
  id: "vm.read_memory",
  name: "Read Memory",
  description: "Read a range of bytes from virtual machine memory. Max 4KB per call.",
  category: "debugging",
  requiredCapability: "vm.memory.read",
  isStateChanging: false,
  inputSchema: {
    type: "object",
    properties: {
      machineId: {
        type: "string",
        description: "The ID of the virtual machine",
        required: true,
      },
      address: {
        type: "number",
        description: "Starting memory address (hex or decimal)",
        required: true,
      },
      length: {
        type: "number",
        description: "Number of bytes to read (max 4096)",
        required: true,
      },
    },
    required: ["machineId", "address", "length"],
  },
  outputDescription: "Array of byte values",
};

export const VM_TOOL_LIST_DISK: VmToolSchema = {
  id: "vm.list_disk",
  name: "List Disk Files",
  description: "List files on a virtual machine's virtual disk.",
  category: "debugging",
  requiredCapability: "vm.disk.read",
  isStateChanging: false,
  inputSchema: {
    type: "object",
    properties: {
      machineId: {
        type: "string",
        description: "The ID of the virtual machine",
        required: true,
      },
    },
    required: ["machineId"],
  },
  outputDescription: "Array of {name, size} for disk files",
};

export const VM_TOOL_LIST_SNAPSHOTS: VmToolSchema = {
  id: "vm.list_snapshots",
  name: "List Snapshots",
  description: "List all snapshots for a virtual machine.",
  category: "debugging",
  requiredCapability: "vm.snapshots.read",
  isStateChanging: false,
  inputSchema: {
    type: "object",
    properties: {
      machineId: {
        type: "string",
        description: "The ID of the virtual machine",
        required: true,
      },
    },
    required: ["machineId"],
  },
  outputDescription: "Array of {id, machineId, name, timestamp}",
};

// ===== Analysis Tools (AI-assisted) =====

export const VM_TOOL_ANALYZE_ASSEMBLY: VmToolSchema = {
  id: "vm.analyze_assembly",
  name: "Analyze Assembly",
  description: "Analyze RV32 assembly source code and explain what it does. Returns AI-generated explanation.",
  category: "analysis",
  requiredCapability: "ai.generation.request",
  isStateChanging: false,
  inputSchema: {
    type: "object",
    properties: {
      machineId: {
        type: "string",
        description: "The ID of the virtual machine (for context)",
      },
      source: {
        type: "string",
        description: "RV32 assembly source code to analyze",
        required: true,
      },
    },
    required: ["source"],
  },
  outputDescription: "AI-generated explanation of the assembly code",
};

export const VM_TOOL_EXPLAIN_ERROR: VmToolSchema = {
  id: "vm.explain_error",
  name: "Explain Execution Error",
  description: "Explain a CPU trap or assembler error and suggest debugging steps.",
  category: "analysis",
  requiredCapability: "ai.generation.request",
  isStateChanging: false,
  inputSchema: {
    type: "object",
    properties: {
      machineId: {
        type: "string",
        description: "The ID of the virtual machine",
        required: true,
      },
      error: {
        type: "string",
        description: "The error message or trap description",
        required: true,
      },
      pc: {
        type: "number",
        description: "Program counter at time of error",
      },
    },
    required: ["machineId", "error"],
  },
  outputDescription: "AI-generated explanation and debugging suggestions",
};

export const VM_TOOL_GENERATE_ASSEMBLY: VmToolSchema = {
  id: "vm.generate_assembly",
  name: "Generate RV32 Assembly",
  description: "Generate RV32 assembly code based on a description of what the program should do.",
  category: "generation",
  requiredCapability: "ai.generation.request",
  isStateChanging: false,
  inputSchema: {
    type: "object",
    properties: {
      description: {
        type: "string",
        description: "Description of what the assembly program should do",
        required: true,
      },
      machineId: {
        type: "string",
        description: "Target machine ID (for environment context)",
      },
    },
    required: ["description"],
  },
  outputDescription: "Generated RV32 assembly source code",
};

// ===== State-Changing Tools (Require Approval) =====

export const VM_TOOL_CREATE_SNAPSHOT: VmToolSchema = {
  id: "vm.create_snapshot",
  name: "Create Snapshot",
  description: "Create a snapshot of a virtual machine's current state. REQUIRES USER APPROVAL.",
  category: "lifecycle",
  requiredCapability: "vm.snapshots.create",
  isStateChanging: true,
  inputSchema: {
    type: "object",
    properties: {
      machineId: {
        type: "string",
        description: "The ID of the virtual machine",
        required: true,
      },
      name: {
        type: "string",
        description: "Optional name for the snapshot",
      },
    },
    required: ["machineId"],
  },
  outputDescription: "Created snapshot info {id, machineId, name, timestamp}",
};

export const VM_TOOL_RESET_MACHINE: VmToolSchema = {
  id: "vm.reset_machine",
  name: "Reset Machine",
  description: "Reset a virtual machine to its firmware state. REQUIRES USER APPROVAL.",
  category: "lifecycle",
  requiredCapability: "vm.machine.reset",
  isStateChanging: true,
  inputSchema: {
    type: "object",
    properties: {
      machineId: {
        type: "string",
        description: "The ID of the virtual machine to reset",
        required: true,
      },
    },
    required: ["machineId"],
  },
  outputDescription: "{ok: boolean}",
};

export const VM_TOOL_RESTORE_SNAPSHOT: VmToolSchema = {
  id: "vm.restore_snapshot",
  name: "Restore Snapshot",
  description: "Restore a virtual machine to a previous snapshot. REQUIRES USER APPROVAL.",
  category: "lifecycle",
  requiredCapability: "vm.machine.reset",
  isStateChanging: true,
  inputSchema: {
    type: "object",
    properties: {
      machineId: {
        type: "string",
        description: "The ID of the virtual machine",
        required: true,
      },
      snapshotId: {
        type: "string",
        description: "The ID of the snapshot to restore",
        required: true,
      },
    },
    required: ["machineId", "snapshotId"],
  },
  outputDescription: "{ok: boolean}",
};

// ===== Tool Registry =====

export const VM_TOOL_REGISTRY: VmToolSchema[] = [
  // Inspection
  VM_TOOL_LIST_MACHINES,
  VM_TOOL_INSPECT_MACHINE,
  // Debugging (read-only)
  VM_TOOL_READ_REGISTERS,
  VM_TOOL_READ_MEMORY,
  VM_TOOL_LIST_DISK,
  VM_TOOL_LIST_SNAPSHOTS,
  // Analysis
  VM_TOOL_ANALYZE_ASSEMBLY,
  VM_TOOL_EXPLAIN_ERROR,
  // Generation
  VM_TOOL_GENERATE_ASSEMBLY,
  // Lifecycle (state-changing, require approval)
  VM_TOOL_CREATE_SNAPSHOT,
  VM_TOOL_RESET_MACHINE,
  VM_TOOL_RESTORE_SNAPSHOT,
];

export function getToolById(id: string): VmToolSchema | undefined {
  return VM_TOOL_REGISTRY.find((tool) => tool.id === id);
}

export function getToolsByCategory(category: VmToolCategory): VmToolSchema[] {
  return VM_TOOL_REGISTRY.filter((tool) => tool.category === category);
}

export function getReadOnlyTools(): VmToolSchema[] {
  return VM_TOOL_REGISTRY.filter((tool) => !tool.isStateChanging);
}

export function getStateChangingTools(): VmToolSchema[] {
  return VM_TOOL_REGISTRY.filter((tool) => tool.isStateChanging);
}
