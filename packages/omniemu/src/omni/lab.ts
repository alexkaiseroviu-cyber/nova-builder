import { readConsole } from "./console.ts";
import { Cpu, imageProblem, type CpuImage } from "./cpu.ts";
import {
  listDisk,
  packDisk,
  refreshStockNotes,
  removeFile,
  sanitizeName,
  seedDisk,
  upsertFile,
} from "./disk.ts";
import { getFirmware } from "./firmware.ts";
import { assemble, STARTER_SOURCE } from "./assemble.ts";
import { idbDel, idbGet, idbKeys, idbSet, idbWrite } from "./idb.ts";
import { migrateSavedState } from "./saved-state.ts";
import { LIMITS } from "./layout.ts";
import { canStart, defaultLattice, newId, type LatticeProfile, type Profile } from "./profiles.ts";

const META_KEY = "omniemu.meta.v1";

export type MachineStatus = "stopped" | "running" | "paused" | "halted" | "fault";

export type LogLine = {
  id: string;
  t: number;
  level: "info" | "warn" | "error";
  text: string;
};

export type SnapMeta = {
  id: string;
  instanceId: string;
  name: string;
  t: number;
};

/** Reconcile localStorage and IndexedDB snapshot indexes against actual snap:* blobs. */
export function mergeSnapIndex(
  local: SnapMeta[],
  idb: SnapMeta[] | null,
  blobIds: Set<string>,
): { index: SnapMeta[]; orphans: string[] } {
  const chosen = idb ?? local;
  const seen = new Set<string>();
  const index: SnapMeta[] = [];
  for (const item of chosen) {
    if (!blobIds.has(item.id) || seen.has(item.id)) continue;
    seen.add(item.id);
    index.push(item);
  }
  const orphans: string[] = [];
  for (const id of blobIds) {
    if (!seen.has(id)) orphans.push(id);
  }
  return { index, orphans };
}

function matchesFirmware(ram: Uint8Array, fw: Uint8Array): boolean {
  const n = Math.min(32, ram.length, fw.length);
  for (let i = 0; i < n; i++) {
    if (ram[i] !== fw[i]) return false;
  }
  return n > 0;
}

function sameSnapIndex(a: SnapMeta[] | null, b: SnapMeta[]): boolean {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.id !== b[i]!.id || a[i]!.instanceId !== b[i]!.instanceId || a[i]!.t !== b[i]!.t)
      return false;
  }
  return true;
}

type Resume = CpuImage & { status: MachineStatus };

type Instance = {
  id: string;
  profileId: string;
  cpu: Cpu | null;
  status: MachineStatus;
  error: string | null;
  mips: number;
  cyclesAt: number;
  markedAt: number;
  releaseAt: number;
  busy: boolean;
};

type Meta = {
  version: 1;
  profiles: Profile[];
  instances: { id: string; profileId: string }[];
  focusId: string | null;
  snaps: SnapMeta[];
};

export type AssembleError = { line: number | null; message: string };

/** Split an assembler message ("line 3: unknown instruction ...") into its line and text. */
export function parseAssembleError(message: string): AssembleError {
  const match = /^line (\d+):\s*([\s\S]*)$/.exec(message.trim());
  if (!match) return { line: null, message: message.trim() };
  return { line: Number(match[1]), message: match[2]!.trim() || message.trim() };
}

export type LabSnap = {
  ready: boolean;
  profiles: Profile[];
  focusId: string | null;
  instances: {
    id: string;
    profileId: string;
    status: MachineStatus;
    error: string | null;
    mips: number;
    cycles: number;
    busy: boolean;
  }[];
  logs: LogLine[];
  snaps: SnapMeta[];
  files: { name: string; size: number }[];
  consoleText: string;
  source: string;
  assembleError: AssembleError | null;
  pc: number;
  sp: number;
  width: number;
  height: number;
  dpi: number;
  residentKB: number;
  executing: number;
};

const EMPTY: LabSnap = {
  ready: false,
  profiles: [],
  focusId: null,
  instances: [],
  logs: [],
  snaps: [],
  files: [],
  consoleText: "",
  source: "",
  assembleError: null,
  pc: 0,
  sp: 0,
  width: 320,
  height: 200,
  dpi: 160,
  residentKB: 0,
  executing: 0,
};

function stamp(t = Date.now()): string {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, "0");
  return `snap ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

class Lab {
  private profiles: Profile[] = [];
  private instances = new Map<string, Instance>();
  private disks = new Map<string, Uint8Array>();
  private sources = new Map<string, string>();
  private sourceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private assembleErrors = new Map<string, AssembleError>();
  private diskWrites = new Map<string, Promise<void>>();
  private snaps: SnapMeta[] = [];
  private logs: LogLine[] = [];
  private focusId: string | null = null;
  private ready = false;
  private consoleText = "";
  private snap: LabSnap = EMPTY;
  private startPromise: Promise<void> | null = null;
  private lastStats = 0;
  private lastSave = 0;
  private saving = false;
  private presenters = new Set<(cpu: Cpu | null) => void>();
  private listeners = new Set<() => void>();

  start(): Promise<void> {
    if (typeof window === "undefined") return Promise.resolve();
    if (!this.startPromise) {
      this.startPromise = this.boot().catch((error: unknown) => {
        this.ready = true;
        this.log("error", error instanceof Error ? error.message : "The console failed to start");
      });
    }
    return this.startPromise;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = () => this.snap;

  getServerSnapshot = () => EMPTY;

  addPresenter(fn: (cpu: Cpu | null) => void): () => void {
    this.presenters.add(fn);
    fn(this.focusedCpu());
    return () => this.presenters.delete(fn);
  }

  focus(id: string): void {
    if (!this.instances.has(id)) return;
    this.focusId = id;
    this.publish();
    this.paint();
  }

  create(profile: Profile): boolean {
    if (this.profiles.some((item) => item.name.toLowerCase() === profile.name.toLowerCase())) {
      this.log("warn", "A machine with that name already exists.");
      return false;
    }
    this.profiles.push(profile);
    const inst = this.make(newId(), profile.id);
    this.instances.set(inst.id, inst);
    this.focusId = inst.id;
    const disk = seedDisk(profile.diskKB * 1024);
    this.disks.set(inst.id, disk);
    this.sources.set(inst.id, STARTER_SOURCE);
    void idbSet(`disk:${inst.id}`, disk).catch(() =>
      this.log("warn", "Could not store the new disk."),
    );
    this.saveMeta();
    this.log("info", `Created ${profile.name}.`);
    return true;
  }

  async apply(next: Profile): Promise<void> {
    const current = this.profiles.find((item) => item.id === next.id);
    const inst = [...this.instances.values()].find((item) => item.profileId === next.id);
    if (!current || !inst) return;
    if (
      this.profiles.some(
        (item) => item.id !== next.id && item.name.toLowerCase() === next.name.toLowerCase(),
      )
    ) {
      inst.error = "A machine with that name already exists.";
      this.publish();
      return;
    }
    const live = inst.status === "running" || inst.status === "paused";
    if (live) {
      if (
        current.ramKB !== next.ramKB ||
        current.width !== next.width ||
        current.diskKB !== next.diskKB
      ) {
        inst.error = "Power off before changing memory, display, or disk size.";
        this.publish();
        return;
      }
    }
    if (!live) {
      const shapeChanged =
        current.ramKB !== next.ramKB ||
        current.width !== next.width ||
        current.height !== next.height;
      const diskChanged = current.diskKB !== next.diskKB;
      if (diskChanged) {
        const existing = this.disks.get(inst.id);
        try {
          const files = existing ? listDisk(existing) : [];
          const packed =
            files.length > 0 ? packDisk(files, next.diskKB * 1024) : seedDisk(next.diskKB * 1024);
          this.disks.set(inst.id, packed);
          await idbSet(`disk:${inst.id}`, packed);
        } catch (error) {
          inst.error = error instanceof Error ? error.message : "Disk resize failed";
          this.publish();
          return;
        }
      }
      if (shapeChanged || diskChanged) {
        inst.cpu?.setClock(false);
        inst.cpu = null;
        inst.status = "stopped";
        await idbDel(`resume:${inst.id}`).catch(() => undefined);
      }
    }
    this.profiles = this.profiles.map((item) => (item.id === next.id ? next : item));
    inst.error = null;
    this.saveMeta();
    this.log("info", `Updated ${next.name}.`);
  }

  async remove(id: string): Promise<void> {
    const inst = this.instances.get(id);
    if (!inst) return;
    inst.cpu?.setClock(false);
    const doomed = this.snaps.filter((item) => item.instanceId === id);
    this.instances.delete(id);
    this.profiles = this.profiles.filter((item) => item.id !== inst.profileId);
    this.snaps = this.snaps.filter((item) => item.instanceId !== id);
    this.disks.delete(id);
    const timer = this.sourceTimers.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.sourceTimers.delete(id);
    }
    this.sources.delete(id);
    this.assembleErrors.delete(id);
    if (this.focusId === id) this.focusId = this.instances.keys().next().value ?? null;
    await idbWrite({
      put: [["meta:snaps", this.snaps]],
      del: [
        `disk:${id}`,
        `resume:${id}`,
        `source:${id}`,
        ...doomed.map((item) => `snap:${item.id}`),
      ],
    }).catch(() => this.log("warn", "Some saved state could not be deleted."));
    this.saveMeta();
    this.log("info", "Deleted the machine.");
    if (this.instances.size === 0) {
      await this.seed();
      this.publish();
      this.paint();
    }
  }

  async power(): Promise<void> {
    const inst = this.focusedInst();
    const profile = this.focusedProfile();
    if (!inst || !profile || inst.busy) return;
    if (inst.status !== "stopped") {
      inst.busy = true;
      try {
        inst.cpu?.setClock(false);
        if (inst.cpu) {
          await this.persistDisk(inst.id, inst.cpu.disk);
          await idbDel(`resume:${inst.id}`).catch(() => undefined);
        }
        inst.cpu = null;
        inst.status = "stopped";
        inst.error = null;
        inst.mips = 0;
        this.log("info", `Powered off ${profile.name}.`);
      } finally {
        inst.busy = false;
        this.publish();
      }
      return;
    }
    const held = this.pressure(inst.id);
    const gate = canStart(held.executing, held.residentKB, profile.ramKB);
    if (!gate.ok) {
      inst.error = gate.reason;
      this.log("warn", gate.reason);
      this.publish();
      return;
    }
    inst.busy = true;
    try {
      const resumed = await this.adoptResume(inst.id);
      if (!resumed) await this.coldBoot(inst.id);
      this.log(
        "info",
        resumed ? `Restored the saved hart for ${profile.name}.` : `Powered on ${profile.name}.`,
      );
    } finally {
      inst.busy = false;
      this.publish();
    }
  }

  private async adoptResume(id: string): Promise<boolean> {
    const resume = await idbGet<Resume>(`resume:${id}`);
    const inst = this.instances.get(id);
    const profile = inst ? this.profileOf(inst.profileId) : undefined;
    if (!resume || !inst || !profile) return false;
    return this.admit(id, profile, resume, true);
  }

  private async admit(
    id: string,
    profile: LatticeProfile,
    resume: Resume,
    forceRun: boolean,
  ): Promise<boolean> {
    const problem = imageProblem(resume, {
      ramBytes: profile.ramKB * 1024,
      width: profile.width,
      height: profile.height,
      diskBytes: profile.diskKB * 1024,
    });
    if (problem) {
      this.log("error", `${profile.name}: ${problem}`);
      await idbDel(`resume:${id}`).catch(() => undefined);
      return false;
    }
    const inst = this.instances.get(id);
    if (!inst) return false;
    const willRun = forceRun ? !resume.halted : resume.status === "running" && !resume.halted;
    const held = this.pressure(id);
    const gate = canStart(willRun ? held.executing : 0, held.residentKB, profile.ramKB);
    if (!gate.ok) {
      this.log("warn", `${profile.name} stayed off. ${gate.reason}`);
      return false;
    }
    const fw = getFirmware();
    const cpu = new Cpu({
      ramKB: profile.ramKB,
      width: profile.width,
      height: profile.height,
      disk: resume.disk.slice(),
      firmware: fw,
    });
    cpu.restore(resume);
    if (!matchesFirmware(cpu.ram, fw.bytes)) cpu.symbols = new Map();
    this.disks.set(id, cpu.disk);
    inst.cpu = cpu;
    inst.status = resume.halted
      ? resume.trap
        ? "fault"
        : "halted"
      : willRun
        ? "running"
        : "paused";
    inst.error = resume.trap;
    inst.cyclesAt = cpu.cycles;
    inst.markedAt = performance.now();
    if (inst.status === "running") cpu.setClock(true);
    return true;
  }

  private pressure(exceptId?: string): { executing: number; residentKB: number } {
    let executing = 0;
    let residentKB = 0;
    for (const inst of this.instances.values()) {
      if (inst.id === exceptId || !inst.cpu) continue;
      const row = this.profileOf(inst.profileId);
      if (!row) continue;
      residentKB += row.ramKB;
      if (inst.status === "running") executing += 1;
    }
    return { executing, residentKB };
  }

  pause(): void {
    const inst = this.focusedInst();
    if (!inst?.cpu || inst.cpu.halted) return;
    if (inst.status === "running") {
      inst.status = "paused";
      inst.cpu.setClock(false);
      inst.mips = 0;
      this.log("info", "Paused.");
      void this.saveResumes();
      return;
    }
    if (inst.status === "paused") {
      const gate = canStart(this.pressure(inst.id).executing, this.pressure().residentKB, 0);
      if (!gate.ok) {
        inst.error = gate.reason;
        this.log("warn", gate.reason);
        this.publish();
        return;
      }
      inst.status = "running";
      inst.cpu.setClock(true);
      inst.error = null;
      this.log("info", "Resumed.");
    }
  }

  async reset(): Promise<void> {
    const inst = this.focusedInst();
    const profile = this.focusedProfile();
    if (!inst || !profile || inst.busy) return;
    const held = this.pressure(inst.id);
    const gate = canStart(held.executing, held.residentKB, profile.ramKB);
    if (!gate.ok) {
      inst.error = gate.reason;
      this.log("warn", gate.reason);
      this.publish();
      return;
    }
    inst.busy = true;
    try {
      await idbDel(`resume:${inst.id}`).catch(() => undefined);
      this.assembleErrors.delete(inst.id);
      await this.coldBoot(inst.id);
      this.log("info", "Rebooted the hart. The disk was kept.");
    } finally {
      inst.busy = false;
      this.publish();
    }
  }

  setSource(text: string): void {
    const inst = this.focusedInst();
    const profile = this.focusedProfile();
    if (!inst || !profile) return;
    this.sources.set(inst.id, text);
    this.assembleErrors.delete(inst.id);
    this.publish();
    const prev = this.sourceTimers.get(inst.id);
    if (prev !== undefined) clearTimeout(prev);
    const id = inst.id;
    const timer = setTimeout(() => {
      this.sourceTimers.delete(id);
      void idbSet(`source:${id}`, text).catch(() => {
        this.log("warn", "Could not save the source buffer.");
      });
    }, 300);
    this.sourceTimers.set(id, timer);
  }

  private async flushSource(id: string, text: string): Promise<void> {
    const prev = this.sourceTimers.get(id);
    if (prev !== undefined) {
      clearTimeout(prev);
      this.sourceTimers.delete(id);
    }
    try {
      await idbSet(`source:${id}`, text);
    } catch {
      this.log("warn", "Could not save the source buffer.");
    }
  }

  async runSource(source: string): Promise<void> {
    const inst = this.focusedInst();
    const profile = this.focusedProfile();
    if (!inst || !profile) return;
    if (!inst.cpu) {
      this.log("warn", "Power on the Lattice machine before running a program.");
      return;
    }
    if (inst.busy) return;
    this.sources.set(inst.id, source);
    await this.flushSource(inst.id, source);
    let image: { bytes: Uint8Array; symbols: Map<string, number> };
    try {
      image = assemble(source);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Assembly failed.";
      this.assembleErrors.set(inst.id, parseAssembleError(message));
      this.log("error", message);
      this.publish();
      return;
    }
    if (!inst.cpu) return;
    if (inst.status !== "running") {
      const held = this.pressure();
      const gate = canStart(this.pressure(inst.id).executing, held.residentKB, 0);
      if (!gate.ok) {
        inst.error = gate.reason;
        this.log("warn", gate.reason);
        this.publish();
        return;
      }
    }
    try {
      inst.cpu.loadImage(image);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not load the image.";
      this.assembleErrors.set(inst.id, { line: null, message });
      this.log("error", message);
      this.publish();
      return;
    }
    this.assembleErrors.delete(inst.id);
    inst.cpu.setClock(true);
    inst.status = "running";
    inst.error = null;
    inst.cyclesAt = 0;
    inst.markedAt = performance.now();
    inst.mips = 0;
    this.log(
      "info",
      `Loaded ${image.bytes.length} bytes onto ${profile.name}. Cinder is not in this image — Reset brings Cinder back.`,
    );
    this.paint();
  }

  async snapshot(): Promise<void> {
    const inst = this.focusedInst();
    if (!inst?.cpu) {
      this.log("warn", "Power on a Lattice machine before taking a snapshot.");
      return;
    }
    const meta: SnapMeta = { id: newId(), instanceId: inst.id, name: stamp(), t: Date.now() };
    const body: Resume = { ...inst.cpu.capture(), status: inst.status };
    const prevSnaps = this.snaps;
    let nextSnaps = [...prevSnaps, meta];
    const mine = nextSnaps.filter((item) => item.instanceId === inst.id);
    let evicted: SnapMeta | null = null;
    if (mine.length > 8) {
      evicted = mine.reduce((a, b) => (a.t <= b.t ? a : b));
      nextSnaps = nextSnaps.filter((item) => item.id !== evicted!.id);
    }
    try {
      await idbWrite({
        put: [
          [`snap:${meta.id}`, body],
          ["meta:snaps", nextSnaps],
        ],
        del: evicted ? [`snap:${evicted.id}`] : [],
      });
    } catch {
      this.log("error", "Snapshot failed. Browser storage may be full.");
      return;
    }
    this.snaps = nextSnaps;
    if (!this.writeMetaStorage()) {
      this.snaps = prevSnaps;
      await idbWrite({
        put: [["meta:snaps", prevSnaps]],
        del: [`snap:${meta.id}`],
      }).catch(() => undefined);
      this.log("error", "Snapshot failed: could not save the machine list.");
      return;
    }
    this.log("info", `Saved ${meta.name}.`);
  }

  async restore(snapId: string): Promise<void> {
    const meta = this.snaps.find((item) => item.id === snapId);
    if (!meta) return;
    const inst = this.instances.get(meta.instanceId);
    const profile = inst ? this.profileOf(inst.profileId) : undefined;
    if (!inst || !profile) return;
    const body = await idbGet<Resume>(`snap:${snapId}`);
    if (!body) {
      this.log("error", "That snapshot is no longer in storage.");
      this.snaps = this.snaps.filter((item) => item.id !== snapId);
      await idbSet("meta:snaps", this.snaps).catch(() => undefined);
      this.saveMeta();
      return;
    }
    if (
      body.ram.length !== profile.ramKB * 1024 ||
      body.width !== profile.width ||
      body.height !== profile.height
    ) {
      this.log(
        "error",
        `Snapshot is ${body.ram.length / 1024} KB at ${body.width}×${body.height}. This machine is ${profile.ramKB} KB at ${profile.width}×${profile.height}.`,
      );
      return;
    }
    const problem = imageProblem(body, {
      ramBytes: profile.ramKB * 1024,
      width: profile.width,
      height: profile.height,
      diskBytes: profile.diskKB * 1024,
    });
    if (problem) {
      this.log("error", problem);
      return;
    }
    const held = this.pressure(inst.id);
    const gate = canStart(0, held.residentKB, profile.ramKB);
    if (!gate.ok) {
      this.log("warn", gate.reason);
      return;
    }
    const fw = getFirmware();
    const cpu = new Cpu({
      ramKB: profile.ramKB,
      width: profile.width,
      height: profile.height,
      disk: body.disk.slice(),
      firmware: fw,
    });
    cpu.restore(body);
    if (!matchesFirmware(cpu.ram, fw.bytes)) cpu.symbols = new Map();
    cpu.setClock(false);
    this.disks.set(inst.id, cpu.disk);
    inst.cpu = cpu;
    inst.status = body.halted ? (body.trap ? "fault" : "halted") : "paused";
    inst.error = body.trap;
    inst.cyclesAt = cpu.cycles;
    inst.markedAt = performance.now();
    this.focusId = inst.id;
    this.log(
      "info",
      `Restored ${meta.name}. ${inst.status === "paused" ? "Resume to continue." : "The hart is stopped."}`,
    );
    this.publish();
    this.paint();
  }

  async deleteSnap(snapId: string): Promise<void> {
    const nextSnaps = this.snaps.filter((item) => item.id !== snapId);
    try {
      await idbWrite({
        put: [["meta:snaps", nextSnaps]],
        del: [`snap:${snapId}`],
      });
    } catch {
      this.log("error", "Could not delete the snapshot.");
      return;
    }
    this.snaps = nextSnaps;
    this.saveMeta();
    this.log("info", "Deleted the snapshot.");
  }

  importFile(name: string, data: Uint8Array): void {
    const inst = this.focusedInst();
    if (!inst) return;
    const disk = inst.cpu?.disk ?? this.disks.get(inst.id);
    if (!disk) {
      this.log("warn", "The disk is not loaded yet.");
      return;
    }
    if (data.byteLength > disk.byteLength) {
      this.log(
        "error",
        `That file is ${data.byteLength} bytes. The disk is ${disk.byteLength} bytes.`,
      );
      return;
    }
    const clean = sanitizeName(name);
    if (!clean) {
      this.log("warn", "That file name is empty after stripping the path.");
      return;
    }
    try {
      upsertFile(disk, clean, data);
    } catch (error) {
      this.log("error", error instanceof Error ? error.message : "Could not copy the file");
      return;
    }
    this.disks.set(inst.id, disk);
    void this.persistDisk(inst.id, disk);
    this.log("info", `Copied ${clean} onto the disk (${data.byteLength} bytes).`);
  }

  exportFile(name: string): Uint8Array | null {
    const inst = this.focusedInst();
    const disk = inst?.cpu?.disk ?? (inst ? this.disks.get(inst.id) : undefined);
    if (!disk) return null;
    const hit = listDisk(disk).find((file) => file.name === name);
    return hit ? hit.data.slice() : null;
  }

  deleteFile(name: string): void {
    const inst = this.focusedInst();
    const disk = inst?.cpu?.disk ?? (inst ? this.disks.get(inst.id) : undefined);
    if (!disk) return;
    if (!removeFile(disk, name)) {
      this.log("warn", `No file named ${name}.`);
      return;
    }
    void this.persistDisk(inst!.id, disk);
    this.log("info", `Removed ${name} from the disk.`);
  }

  key(code: number): void {
    const inst = this.focusedInst();
    if (!inst?.cpu || inst.status !== "running" || inst.cpu.halted) {
      if (inst && inst.status === "paused") inst.error = "Resume the hart to type.";
      else if (inst && inst.status === "stopped") inst.error = "Power on to type.";
      this.publish();
      return;
    }
    if (!inst.cpu.pushKey(code & 0xff)) inst.error = "The key buffer is full.";
    else if (inst.error === "The key buffer is full." || inst.error === "Resume the hart to type.")
      inst.error = null;
  }

  paste(text: string): void {
    const inst = this.focusedInst();
    if (!inst?.cpu || inst.status !== "running" || inst.cpu.halted) {
      this.key(0);
      return;
    }
    inst.cpu.pushText(text);
  }

  pointer(x: number, y: number, buttons: number): void {
    const inst = this.focusedInst();
    if (!inst?.cpu || inst.status !== "running") return;
    if (buttons & 1) {
      inst.releaseAt = 0;
      inst.cpu.setPointer(x, y, buttons);
      return;
    }
    if (inst.cpu.mouseBtn & 1) {
      inst.releaseAt = performance.now() + 40;
      inst.cpu.setPointer(x, y, inst.cpu.mouseBtn);
      return;
    }
    inst.cpu.setPointer(x, y, 0);
  }

  clearLogs(): void {
    this.logs = [];
    this.publish();
  }

  private async boot(): Promise<void> {
    await this.load();
    this.ready = true;
    this.publish();
    this.paint();
    requestAnimationFrame(this.frame);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") void this.saveResumes();
    });
  }

  private frame = (now: number) => {
    const running = [...this.instances.values()].filter(
      (item) => item.status === "running" && item.cpu && !item.cpu.halted,
    );
    const budget = Math.max(20_000, Math.floor(LIMITS.frameBudget / Math.max(1, running.length)));
    for (const inst of running) {
      const cpu = inst.cpu!;
      if (inst.releaseAt && now >= inst.releaseAt) {
        cpu.setPointer(cpu.mouseX, cpu.mouseY, 0);
        inst.releaseAt = 0;
      }
      cpu.run(budget);
      if (cpu.diskDirty) {
        cpu.diskDirty = false;
        void this.persistDisk(inst.id, cpu.disk);
      }
      if (cpu.halted) {
        cpu.setClock(false);
        inst.status = cpu.trap ? "fault" : "halted";
        inst.error = cpu.trap;
        inst.mips = 0;
        this.log(cpu.trap ? "error" : "info", cpu.trap ?? "The guest halted.");
      }
    }
    this.paint();
    const text = this.consoleNow();
    const statsDue = now - this.lastStats > 250 && running.length > 0;
    if (statsDue) {
      for (const inst of running) {
        const cpu = inst.cpu!;
        const dt = now - inst.markedAt;
        if (dt > 0) inst.mips = (cpu.cycles - inst.cyclesAt) / dt / 1000;
        inst.cyclesAt = cpu.cycles;
        inst.markedAt = now;
      }
      this.lastStats = now;
    }
    if (text !== this.consoleText || statsDue) {
      this.consoleText = text;
      this.publish();
    }
    if (now - this.lastSave > 8000) {
      this.lastSave = now;
      void this.saveResumes();
    }
    requestAnimationFrame(this.frame);
  };

  private paint(): void {
    const cpu = this.focusedCpu();
    for (const present of this.presenters) present(cpu);
  }

  private async load(): Promise<void> {
    const raw = localStorage.getItem(META_KEY);
    if (!raw) {
      await this.seed();
      return;
    }
    let meta: unknown;
    try {
      meta = JSON.parse(raw) as unknown;
    } catch {
      await this.seed();
      return;
    }
    const saved = meta as Partial<Meta> | null;
    if (
      !saved ||
      typeof saved !== "object" ||
      saved.version !== 1 ||
      !Array.isArray(saved.profiles)
    ) {
      await this.seed();
      return;
    }
    const localSnaps = Array.isArray(saved.snaps) ? saved.snaps : [];
    const [idbSnaps, snapKeys] = await Promise.all([
      idbGet<SnapMeta[]>("meta:snaps").catch(() => null),
      idbKeys("snap:").catch(() => [] as string[]),
    ]);
    const blobIds = new Set(snapKeys.map((key) => key.slice(5)));
    const reconciled = mergeSnapIndex(localSnaps, idbSnaps, blobIds);
    const migrated = migrateSavedState(saved, reconciled.index);
    if (!migrated) {
      await this.seed();
      return;
    }
    this.snaps = migrated.snaps;
    const staleKeys = [
      ...reconciled.orphans.map((id) => `snap:${id}`),
      ...migrated.droppedSnapIds.map((id) => `snap:${id}`),
      ...migrated.droppedInstanceIds.flatMap((id) => [
        `disk:${id}`,
        `resume:${id}`,
        `source:${id}`,
      ]),
    ];
    if (staleKeys.length > 0 || migrated.changed || !sameSnapIndex(idbSnaps, this.snaps)) {
      await idbWrite({
        put: [["meta:snaps", this.snaps]],
        del: [...new Set(staleKeys)],
      }).catch(() => undefined);
    }
    this.profiles = migrated.profiles;
    for (const row of migrated.instances) {
      this.instances.set(row.id, this.make(row.id, row.profileId));
    }
    if (migrated.droppedNames.length > 0) {
      const names = migrated.droppedNames.map((name) => `“${name}”`).join(", ");
      this.log("info", `Removed saved machines that are not Lattice: ${names}.`);
    }
    if (this.instances.size === 0) {
      await this.seed();
      return;
    }
    this.focusId = migrated.focusId;
    for (const inst of this.instances.values()) {
      const profile = this.profileOf(inst.profileId);
      if (!profile) continue;
      const stored = await idbGet<Uint8Array>(`disk:${inst.id}`);
      const disk =
        stored && stored.byteLength === profile.diskKB * 1024
          ? stored
          : seedDisk(profile.diskKB * 1024);
      const notesRefreshed = refreshStockNotes(disk);
      this.disks.set(inst.id, disk);
      if (notesRefreshed) await idbSet("disk:" + inst.id, disk).catch(() => undefined);
      if (!stored || stored.byteLength !== disk.byteLength) {
        this.log(
          "warn",
          stored
            ? `Saved disk for ${profile.name} was ${stored.byteLength} bytes, so it was not loaded.`
            : `No saved disk for ${profile.name}. A fresh disk was written.`,
        );
        await idbSet(`disk:${inst.id}`, disk).catch(() => undefined);
      }
      const savedSource = await idbGet<string>(`source:${inst.id}`).catch(() => null);
      this.sources.set(inst.id, typeof savedSource === "string" ? savedSource : STARTER_SOURCE);
      const resume = await idbGet<Resume>(`resume:${inst.id}`);
      if (resume) await this.admit(inst.id, profile, resume, false);
      if (inst.cpu && refreshStockNotes(inst.cpu.disk)) {
        this.disks.set(inst.id, inst.cpu.disk);
        await this.persistDisk(inst.id, inst.cpu.disk);
      }
    }
    if (migrated.changed || !sameSnapIndex(localSnaps, this.snaps)) {
      this.saveMeta();
    }
    const focus = this.focusedInst();
    const profile = focus ? this.profileOf(focus.profileId) : undefined;
    if (focus && profile && !focus.cpu && this.instances.size === 1 && this.snaps.length === 0) {
      await this.coldBoot(focus.id);
    }
    const resumed = [...this.instances.values()].some((item) => item.cpu);
    this.log(
      "info",
      resumed
        ? "Restored the last Lattice hart."
        : "Lattice is ready. Power on the machine to boot Cinder.",
    );
  }

  private async seed(): Promise<void> {
    const profile = defaultLattice();
    const inst = this.make(newId(), profile.id);
    this.profiles = [profile];
    this.instances.set(inst.id, inst);
    this.focusId = inst.id;
    const disk = seedDisk(profile.diskKB * 1024);
    this.disks.set(inst.id, disk);
    this.sources.set(inst.id, STARTER_SOURCE);
    await idbSet(`disk:${inst.id}`, disk).catch(() => undefined);
    await this.coldBoot(inst.id);
    this.saveMeta();
    this.log("info", "Cinder is on the Lattice hart.");
  }

  private async coldBoot(id: string): Promise<void> {
    const inst = this.instances.get(id);
    const profile = inst ? this.profileOf(inst.profileId) : undefined;
    if (!inst || !profile || profile.backend !== "lattice") return;
    let disk = this.disks.get(id);
    if (!disk || disk.byteLength !== profile.diskKB * 1024) {
      const files = disk ? listDisk(disk) : [];
      try {
        disk =
          files.length > 0
            ? packDisk(files, profile.diskKB * 1024)
            : seedDisk(profile.diskKB * 1024);
      } catch {
        disk = seedDisk(profile.diskKB * 1024);
        this.log("warn", "The previous disk did not fit, so a fresh one was written.");
      }
      this.disks.set(id, disk);
      await idbSet(`disk:${id}`, disk).catch(() => undefined);
    }
    const cpu = new Cpu({
      ramKB: profile.ramKB,
      width: profile.width,
      height: profile.height,
      disk,
      firmware: getFirmware(),
    });
    cpu.setClock(true);
    cpu.run(200_000);
    inst.cpu = cpu;
    inst.cyclesAt = cpu.cycles;
    inst.markedAt = performance.now();
    inst.mips = 0;
    if (cpu.trap) {
      inst.status = "fault";
      inst.error = cpu.trap;
      cpu.setClock(false);
      this.log("error", cpu.trap);
    } else if (cpu.halted) {
      inst.status = "halted";
      inst.error = null;
      cpu.setClock(false);
    } else {
      inst.status = "running";
      inst.error = null;
    }
    this.publish();
  }

  private async saveResumes(): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    try {
      for (const inst of this.instances.values()) {
        if (!inst.cpu) continue;
        if (inst.status === "running" || inst.status === "paused") {
          await idbSet(`resume:${inst.id}`, { ...inst.cpu.capture(), status: inst.status });
          inst.cpu.diskDirty = false;
          await this.persistDisk(inst.id, inst.cpu.disk);
        } else if (inst.cpu.diskDirty) {
          inst.cpu.diskDirty = false;
          await this.persistDisk(inst.id, inst.cpu.disk);
        }
      }
    } catch {
      this.log("warn", "Could not save the running hart.");
    } finally {
      this.saving = false;
    }
  }

  private persistDisk(id: string, disk: Uint8Array): Promise<void> {
    const prev = this.diskWrites.get(id) ?? Promise.resolve();
    const next = prev
      .catch(() => undefined)
      .then(async () => {
        try {
          await idbSet(`disk:${id}`, disk);
        } catch {
          this.log("warn", "Could not store the disk.");
        }
      });
    this.diskWrites.set(id, next);
    return next;
  }

  private make(id: string, profileId: string): Instance {
    return {
      id,
      profileId,
      cpu: null,
      status: "stopped",
      error: null,
      mips: 0,
      cyclesAt: 0,
      markedAt: performance.now(),
      releaseAt: 0,
      busy: false,
    };
  }

  private profileOf(id: string): Profile | undefined {
    return this.profiles.find((item) => item.id === id);
  }

  private focusedInst(): Instance | undefined {
    return this.focusId ? this.instances.get(this.focusId) : undefined;
  }

  private focusedProfile(): Profile | undefined {
    const inst = this.focusedInst();
    return inst ? this.profileOf(inst.profileId) : undefined;
  }

  private focusedCpu(): Cpu | null {
    return this.focusedInst()?.cpu ?? null;
  }

  private consoleNow(): string {
    const cpu = this.focusedCpu();
    if (!cpu) return "";
    try {
      return readConsole(cpu);
    } catch {
      return "";
    }
  }

  private writeMetaStorage(): boolean {
    const meta: Meta = {
      version: 1,
      profiles: this.profiles,
      instances: [...this.instances.values()].map((item) => ({
        id: item.id,
        profileId: item.profileId,
      })),
      focusId: this.focusId,
      snaps: this.snaps,
    };
    try {
      localStorage.setItem(META_KEY, JSON.stringify(meta));
      return true;
    } catch {
      return false;
    }
  }

  private saveMeta(): void {
    if (!this.writeMetaStorage()) {
      this.log("warn", "Could not save the machine list.");
      return;
    }
    this.publish();
  }

  private log(level: LogLine["level"], text: string): void {
    this.logs = [{ id: newId(), t: Date.now(), level, text }, ...this.logs].slice(0, 80);
    this.publish();
  }

  private publish(): void {
    const focus = this.focusedInst();
    const profile = this.focusedProfile();
    const cpu = focus?.cpu ?? null;
    const disk = cpu?.disk ?? (focus ? this.disks.get(focus.id) : undefined);
    let files: { name: string; size: number }[] = [];
    if (disk && profile) {
      try {
        files = listDisk(disk).map((file) => ({ name: file.name, size: file.data.byteLength }));
      } catch {
        files = [];
      }
    }
    // The label always describes the focused machine: its live framebuffer when
    // powered, otherwise its configured display.
    const width = cpu?.width ?? profile?.width ?? 320;
    const height = cpu?.height ?? profile?.height ?? 200;
    const held = this.pressure();
    this.consoleText = this.consoleNow();
    this.snap = {
      ready: this.ready,
      profiles: this.profiles,
      focusId: this.focusId,
      instances: [...this.instances.values()].map((item) => ({
        id: item.id,
        profileId: item.profileId,
        status: item.status,
        error: item.error,
        mips: item.status === "running" ? item.mips : 0,
        cycles: item.cpu?.cycles ?? 0,
        busy: item.busy,
      })),
      logs: this.logs,
      snaps: this.snaps.filter((item) => item.instanceId === this.focusId),
      files,
      consoleText: this.consoleText,
      source: focus && profile ? (this.sources.get(focus.id) ?? STARTER_SOURCE) : "",
      assembleError: focus ? (this.assembleErrors.get(focus.id) ?? null) : null,
      pc: cpu?.pc ?? 0,
      sp: cpu?.reg[2] ?? 0,
      width,
      height,
      dpi: profile?.dpi ?? 160,
      residentKB: held.residentKB,
      executing: held.executing,
    };
    for (const listener of this.listeners) listener();
  }

  // ===== Plugin VM API =====
  // These methods expose read-only inspection and approved lifecycle
  // operations to plugin code through the NOVA plugin SDK.

  listMachines(): {
    id: string;
    name: string;
    status: MachineStatus;
    ramKB: number;
    diskKB: number;
    width: number;
    height: number;
    pc: number;
    cycles: number;
    halted: boolean;
    trap: string | null;
  }[] {
    return [...this.instances.values()].map((inst) => {
      const profile = this.profiles.find((p) => p.id === inst.profileId);
      const cpu = inst.cpu;
      return {
        id: inst.id,
        name: profile?.name ?? "Unknown",
        status: inst.status,
        ramKB: profile?.ramKB ?? 256,
        diskKB: profile?.diskKB ?? 64,
        width: profile?.width ?? 320,
        height: profile?.height ?? 200,
        pc: cpu?.pc ?? 0,
        cycles: cpu?.cycles ?? 0,
        halted: cpu?.halted ?? true,
        trap: cpu?.trap ?? inst.error,
      };
    });
  }

  getMachine(id: string): {
    id: string;
    name: string;
    status: MachineStatus;
    ramKB: number;
    diskKB: number;
    width: number;
    height: number;
    pc: number;
    cycles: number;
    halted: boolean;
    trap: string | null;
  } | null {
    const inst = this.instances.get(id);
    if (!inst) return null;
    const profile = this.profiles.find((p) => p.id === inst.profileId);
    const cpu = inst.cpu;
    return {
      id: inst.id,
      name: profile?.name ?? "Unknown",
      status: inst.status,
      ramKB: profile?.ramKB ?? 256,
      diskKB: profile?.diskKB ?? 64,
      width: profile?.width ?? 320,
      height: profile?.height ?? 200,
      pc: cpu?.pc ?? 0,
      cycles: cpu?.cycles ?? 0,
      halted: cpu?.halted ?? true,
      trap: cpu?.trap ?? inst.error,
    };
  }

  getRegisters(id: string): { index: number; name: string; value: number }[] {
    const inst = this.instances.get(id);
    if (!inst?.cpu) return [];
    const names = [
      "zero", "ra", "sp", "gp", "tp", "t0", "t1", "t2",
      "s0", "s1", "a0", "a1", "a2", "a3", "a4", "a5",
      "a6", "a7", "s2", "s3", "s4", "s5", "s6", "s7",
      "s8", "s9", "s10", "s11", "t3", "t4", "t5", "t6",
    ];
    return Array.from(inst.cpu.reg, (value, index) => ({
      index,
      name: names[index] ?? `x${index}`,
      value,
    }));
  }

  readMemory(id: string, address: number, length: number): number[] {
    const inst = this.instances.get(id);
    if (!inst?.cpu) return [];
    const ram = inst.cpu.ram;
    const result: number[] = [];
    for (let i = 0; i < length && address + i < ram.length; i++) {
      result.push(ram[address + i] ?? 0);
    }
    return result;
  }

  listDiskFiles(id: string): { name: string; size: number }[] {
    const disk = this.disks.get(id);
    if (!disk) return [];
    return listDisk(disk).map((f) => ({ name: f.name, size: f.data.length }));
  }

  listSnapshots(machineId: string): { id: string; machineId: string; name: string; timestamp: number }[] {
    return this.snaps
      .filter((s) => s.instanceId === machineId)
      .map((s) => ({
        id: s.id,
        machineId: s.instanceId,
        name: s.name,
        timestamp: s.t,
      }));
  }

  deleteMachine(id: string): { ok: boolean } {
    const inst = this.instances.get(id);
    if (!inst) return { ok: false };
    // Power off first
    inst.status = "stopped";
    if (inst.cpu) inst.cpu.halted = true;
    this.instances.delete(id);
    this.disks.delete(id);
    this.sources.delete(id);
    if (this.focusId === id) {
      this.focusId = this.instances.keys().next().value ?? null;
    }
    this.saveMeta();
    this.publish();
    this.log("info", `Deleted machine ${id}.`);
    return { ok: true };
  }

  setPower(id: string, on: boolean): { ok: boolean } {
    const inst = this.instances.get(id);
    if (!inst) return { ok: false };
    if (on) {
      // Focus and power on
      this.focusId = id;
      void this.coldBoot(id).catch(() => undefined);
    } else {
      inst.status = "stopped";
      if (inst.cpu) inst.cpu.halted = true;
      this.publish();
    }
    return { ok: true };
  }

  resetMachine(id: string): { ok: boolean } {
    const inst = this.instances.get(id);
    if (!inst) return { ok: false };
    this.focusId = id;
    void this.reset().catch(() => undefined);
    return { ok: true };
  }

  pauseMachine(id: string): { ok: boolean } {
    const inst = this.instances.get(id);
    if (!inst) return { ok: false };
    if (inst.status === "running") {
      this.focusId = id;
      this.pause();
    }
    return { ok: true };
  }

  resumeMachine(id: string): { ok: boolean } {
    const inst = this.instances.get(id);
    if (!inst) return { ok: false };
    if (inst.status === "paused") {
      this.focusId = id;
      void this.coldBoot(id).catch(() => undefined);
    }
    return { ok: true };
  }

  createSnapshotFor(machineId: string, name: string): { id: string; machineId: string; name: string; timestamp: number } | null {
    const inst = this.instances.get(machineId);
    if (!inst?.cpu) return null;
    const snapId = newId();
    const meta: SnapMeta = {
      id: snapId,
      instanceId: machineId,
      name: name || stamp(),
      t: Date.now(),
    };
    const body: Resume = { ...inst.cpu.capture(), status: inst.status };
    this.snaps.push(meta);
    void idbSet(`snap:${snapId}`, body).catch(() => undefined);
    this.saveMeta();
    this.publish();
    return { id: meta.id, machineId: meta.instanceId, name: meta.name, timestamp: meta.t };
  }

  deleteSnapshotById(snapshotId: string): { ok: boolean } {
    const index = this.snaps.findIndex((s) => s.id === snapshotId);
    if (index === -1) return { ok: false };
    this.snaps.splice(index, 1);
    void idbDel(`snap:${snapshotId}`).catch(() => undefined);
    this.saveMeta();
    this.publish();
    return { ok: true };
  }

  async restoreSnapshotById(snapshotId: string): Promise<{ ok: boolean; error?: string }> {
    const meta = this.snaps.find((s) => s.id === snapshotId);
    if (!meta) return { ok: false, error: "Snapshot not found" };
    try {
      await this.restore(snapshotId);
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}

export const lab = new Lab();

if (typeof window !== "undefined") void lab.start();
