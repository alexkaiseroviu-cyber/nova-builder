// OMNIEMU Package Entry Point
// Exports the core virtual machine functionality and UI

// CPU Interpreter
export { Cpu } from "./omni/cpu.ts";
export type { CpuImage, FirmwareImage } from "./omni/cpu.ts";

// Firmware / Monitor
export { getFirmware, buildFirmware } from "./omni/firmware.ts";

// Assembler
export { Asm } from "./omni/asm.ts";
export { assemble, STARTER_SOURCE } from "./omni/assemble.ts";

// Machine Management
export { lab } from "./omni/lab.ts";
export type { MachineStatus, LogLine, SnapMeta, LabSnap } from "./omni/lab.ts";

// Storage
export { idbGet, idbSet, idbDel, idbKeys, idbWrite } from "./omni/idb.ts";

// Profiles & Layout
export { defaultLattice, canStart, newId, suggestMachineName } from "./omni/profiles.ts";
export type { LatticeProfile, Profile } from "./omni/profiles.ts";
export { RAM_BASE, DEV, PAL, X, LIMITS } from "./omni/layout.ts";

// Disk
export { listDisk, packDisk, upsertFile, removeFile, sanitizeName, seedDisk } from "./omni/disk.ts";

// Saved State Migration
export { migrateSavedState } from "./omni/saved-state.ts";

// Console
export { readConsole } from "./omni/console.ts";

// UI Components
export { App as OmniEmuApp } from "./components/omni/app.tsx";
export { Button } from "./components/ui/button.tsx";
export { cn } from "./utils.ts";

// Web Worker Infrastructure
export { OmniWorkerManager } from "./worker/worker-manager.ts";
export type { WorkerManagerOptions } from "./worker/worker-manager.ts";
export {
  OmniWorkerError,
  WorkerInitializationError,
  WorkerExecutionError,
  WorkerTimeoutError,
  WorkerCrashError,
  isWorkerError,
  normalizeWorkerError,
} from "./worker/worker-errors.ts";
export type {
  WorkerRequest,
  WorkerResponse,
  WorkerRequestType,
  WorkerResponseType,
  CpuStateData,
  CpuImageData,
} from "./worker/worker-protocol.ts";
export { WORKER_ERROR_CODES, WorkerProtocolError } from "./worker/worker-protocol.ts";

// Worker Machine Adapter
export {
  WorkerMachine,
  createWorkerMachine,
} from "./worker/worker-machine.ts";
export type {
  WorkerMachineState,
  WorkerMachineStatus,
  WorkerMachineOptions,
} from "./worker/worker-machine.ts";

// AI VM Tools
export {
  VM_TOOL_REGISTRY,
  getToolById,
  getToolsByCategory,
  getReadOnlyTools,
  getStateChangingTools,
} from "./ai/vm-tool-schemas.ts";
export type {
  VmToolSchema,
  VmToolCategory,
} from "./ai/vm-tool-schemas.ts";
export {
  VmToolExecutor,
  createVmToolExecutor,
} from "./ai/vm-tool-executor.ts";
export type {
  VmToolResult,
  ApprovalCallback,
  AiGenerationCallback,
  VmBridge,
  VmMachineInfo,
  VmRegisterInfo,
  VmSnapshotInfo,
  VmDiskFile,
} from "./ai/vm-tool-executor.ts";
