import { useState } from "react";
import { OmniEmuApp, lab as omniLab, type VmBridge } from "@nova/omniemu";
import "@nova/omniemu/styles.css";
import { AiAssistantPanel } from "./AiAssistantPanel";
import { useApp } from "../../state/appServices";
import { Bot } from "lucide-react";

// Create VM bridge from OMNIEMU lab
const vmBridge: VmBridge = {
  listMachines: async () => omniLab.listMachines(),
  getMachine: async (id) => omniLab.getMachine(id),
  getRegisters: async (machineId) => omniLab.getRegisters(machineId),
  readMemory: async (machineId, address, length) => omniLab.readMemory(machineId, address, length),
  listDisk: async (machineId) => omniLab.listDiskFiles(machineId),
  listSnapshots: async (machineId) => omniLab.listSnapshots(machineId),
  createMachine: async (config) => {
    const profile = {
      id: crypto.randomUUID(),
      name: config.name,
      backend: "lattice" as const,
      arch: "rv32" as const,
      cpus: 1 as const,
      ramKB: config.ramKB as 128 | 256 | 512 | 1024,
      diskKB: config.diskKB as 64 | 128 | 256,
      width: 320 as const,
      height: 200 as const,
      dpi: 160,
      createdAt: Date.now(),
    };
    omniLab.create(profile);
    const machines = omniLab.listMachines();
    const created = machines[machines.length - 1];
    if (!created) throw new Error("Failed to create machine");
    return created;
  },
  deleteMachine: async (id) => omniLab.deleteMachine(id),
  powerOn: async (id) => omniLab.setPower(id, true),
  powerOff: async (id) => omniLab.setPower(id, false),
  reset: async (id) => omniLab.resetMachine(id),
  pause: async (id) => omniLab.pauseMachine(id),
  resume: async (id) => omniLab.resumeMachine(id),
  createSnapshot: async (machineId, name) => {
    const snap = omniLab.createSnapshotFor(machineId, name);
    if (!snap) throw new Error("Failed to create snapshot");
    return snap;
  },
  deleteSnapshot: async (snapshotId) => omniLab.deleteSnapshotById(snapshotId),
  restoreSnapshot: async (snapshotId) => omniLab.restoreSnapshotById(snapshotId),
};

export function OmniemuView() {
  const [showAiPanel, setShowAiPanel] = useState(false);
  const { gatewayClient } = useApp();
  const currentMachineId = omniLab.getSnapshot().focusId ?? undefined;

  return (
    <div
      className="omniemu-container flex"
      style={{ height: "calc(100vh - 3.5rem)", width: "100%" }}
    >
      <div className="flex-1 min-w-0 relative">
        <OmniEmuApp />
        {/* AI Panel Toggle Button */}
        <button
          onClick={() => setShowAiPanel(!showAiPanel)}
          className="absolute top-4 right-4 p-2 bg-indigo-600 hover:bg-indigo-700 rounded-lg shadow-lg"
          aria-label={showAiPanel ? "Hide AI Assistant" : "Show AI Assistant"}
          title={showAiPanel ? "Hide AI Assistant" : "Show AI Assistant"}
        >
          <Bot className="h-5 w-5 text-white" />
        </button>
      </div>
      {showAiPanel && (
        <div className="w-80 flex-shrink-0">
          <AiAssistantPanel
            vmBridge={vmBridge}
            gatewayClient={gatewayClient}
            currentMachineId={currentMachineId}
            onClose={() => setShowAiPanel(false)}
          />
        </div>
      )}
    </div>
  );
}
