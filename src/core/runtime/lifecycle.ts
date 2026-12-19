import type { RuntimeState } from "./contracts.js";

export const ALLOWED_RUNTIME_TRANSITIONS: Readonly<
  Record<RuntimeState, ReadonlySet<RuntimeState>>
> = {
  idle: new Set<RuntimeState>(["preparing", "failed"]),
  preparing: new Set<RuntimeState>(["starting", "stopping", "failed", "stopped"]),
  starting: new Set<RuntimeState>(["running", "stopping", "failed", "stopped"]),
  running: new Set<RuntimeState>(["reloading", "stopping", "failed"]),
  reloading: new Set<RuntimeState>(["running", "stopping", "failed"]),
  stopping: new Set<RuntimeState>(["stopped", "failed"]),
  stopped: new Set<RuntimeState>(["preparing", "idle"]),
  failed: new Set<RuntimeState>(["preparing", "stopping", "stopped", "idle"]),
};

export class InvalidRuntimeTransitionError extends Error {
  public readonly from: RuntimeState;
  public readonly to: RuntimeState;

  constructor(from: RuntimeState, to: RuntimeState) {
    super(`Invalid runtime lifecycle transition: "${from}" -> "${to}".`);
    this.name = "InvalidRuntimeTransitionError";
    this.from = from;
    this.to = to;
  }
}

export function canTransitionRuntimeState(
  from: RuntimeState,
  to: RuntimeState
): boolean {
  if (from === to) return false;
  return ALLOWED_RUNTIME_TRANSITIONS[from].has(to);
}

export function assertRuntimeStateTransition(
  from: RuntimeState,
  to: RuntimeState
): void {
  if (!canTransitionRuntimeState(from, to)) {
    throw new InvalidRuntimeTransitionError(from, to);
  }
}

export function isRuntimeActiveState(state: RuntimeState): boolean {
  return (
    state === "preparing" ||
    state === "starting" ||
    state === "running" ||
    state === "reloading"
  );
}
