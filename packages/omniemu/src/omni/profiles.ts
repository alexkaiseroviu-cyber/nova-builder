import { LIMITS } from "./layout.ts";

/** Every machine is a Lattice RV32 hart. Saved machines from other backends are dropped on load. */
export type LatticeProfile = {
  id: string;
  name: string;
  backend: "lattice";
  arch: "rv32";
  cpus: 1;
  ramKB: 128 | 256 | 512 | 1024;
  diskKB: 64 | 128 | 256;
  width: 320 | 400 | 480;
  height: 200 | 240 | 270;
  dpi: number;
  createdAt: number;
};

export type Profile = LatticeProfile;

export const RAM_CHOICES = [128, 256, 512, 1024] as const;
export const DISK_CHOICES = [64, 128, 256] as const;
export const DISPLAY_CHOICES = [
  { width: 320, height: 200 },
  { width: 400, height: 240 },
  { width: 480, height: 270 },
] as const;

/** Scheduler slots are machines whose harts are actually stepping. RAM includes every live hart. */
export function canStart(
  executing: number,
  residentKB: number,
  nextRamKB: number,
): { ok: true } | { ok: false; reason: string } {
  if (executing >= LIMITS.maxRunning) {
    return {
      ok: false,
      reason: `At the ${LIMITS.maxRunning}-machine limit. Pause or power one off first.`,
    };
  }
  if (residentKB + nextRamKB > LIMITS.maxRamKB) {
    return {
      ok: false,
      reason: `That would hold ${residentKB + nextRamKB} KB of guest RAM. The cap is ${LIMITS.maxRamKB} KB, including paused and halted machines.`,
    };
  }
  return { ok: true };
}

export function defaultLattice(name = "Cinder"): LatticeProfile {
  return {
    id: newId(),
    name,
    backend: "lattice",
    arch: "rv32",
    cpus: 1,
    ramKB: 256,
    diskKB: 64,
    width: 320,
    height: 200,
    dpi: 160,
    createdAt: Date.now(),
  };
}

/** First machine is "Cinder"; later ones are "Lattice 2", "Lattice 3", … skipping names in use. */
export function suggestMachineName(existing: string[]): string {
  const taken = new Set(existing.map((name) => name.trim().toLowerCase()));
  if (!taken.has("cinder")) return "Cinder";
  for (let i = 2; i < 10000; i++) {
    const name = `Lattice ${i}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
  return `Lattice ${Date.now()}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Returns a valid Lattice profile built from a saved record, or null when the
 * record is not a Lattice machine (QEMU, Android, Apple, or malformed).
 * Out-of-range Lattice fields fall back to the defaults so the machine still boots.
 */
export function normalizeLatticeProfile(value: unknown): LatticeProfile | null {
  if (!isRecord(value)) return null;
  if (value.backend !== "lattice") return null;
  if (typeof value.id !== "string" || value.id.length === 0) return null;
  const base = defaultLattice();
  const name =
    typeof value.name === "string" && value.name.trim()
      ? value.name.trim().slice(0, 32)
      : base.name;
  const ramKB = (RAM_CHOICES as readonly number[]).includes(value.ramKB as number)
    ? (value.ramKB as LatticeProfile["ramKB"])
    : base.ramKB;
  const diskKB = (DISK_CHOICES as readonly number[]).includes(value.diskKB as number)
    ? (value.diskKB as LatticeProfile["diskKB"])
    : base.diskKB;
  const display =
    DISPLAY_CHOICES.find(
      (choice) => choice.width === value.width && choice.height === value.height,
    ) ?? DISPLAY_CHOICES[0];
  const dpi =
    typeof value.dpi === "number" &&
    Number.isInteger(value.dpi) &&
    value.dpi >= 72 &&
    value.dpi <= 480
      ? value.dpi
      : base.dpi;
  return {
    id: value.id,
    name,
    backend: "lattice",
    arch: "rv32",
    cpus: 1,
    ramKB,
    diskKB,
    width: display.width,
    height: display.height,
    dpi,
    createdAt:
      typeof value.createdAt === "number" && Number.isFinite(value.createdAt)
        ? value.createdAt
        : base.createdAt,
  };
}

export function newId(): string {
  return globalThis.crypto.randomUUID();
}
