import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type PointerEvent,
} from "react";
import {
  Camera,
  Copy,
  Download,
  Pause,
  Play,
  Plus,
  Power,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  Upload,
} from "lucide-react";
import { Button } from "../ui/button";
import type { Cpu } from "../../omni/cpu";
import { lab, type LabSnap, type MachineStatus } from "../../omni/lab";
import { newId, suggestMachineName, type Profile } from "../../omni/profiles";
import { cn } from "../../utils";

const DESKTOP_QUERY = "(min-width: 48rem)";

function subscribeDesktop(onChange: () => void): () => void {
  const query = window.matchMedia(DESKTOP_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function useDesktop(): boolean {
  return useSyncExternalStore(
    subscribeDesktop,
    () => window.matchMedia(DESKTOP_QUERY).matches,
    () => true,
  );
}

function useLab(): LabSnap {
  return useSyncExternalStore(lab.subscribe, lab.getSnapshot, lab.getServerSnapshot);
}

const STATUS_LABEL: Record<MachineStatus, string> = {
  running: "Running",
  paused: "Paused",
  stopped: "Off",
  halted: "Halted",
  fault: "Fault",
};

function dotClass(status: MachineStatus): string {
  if (status === "running") return "bg-ok";
  if (status === "fault") return "bg-danger";
  return "bg-faint";
}

function hex32(value: number): string {
  return (value >>> 0).toString(16).padStart(8, "0");
}

function clock(t: number): string {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

type PanelId = "machine" | "disk" | "log" | "lattice";

type Draft = {
  name: string;
  ramKB: 128 | 256 | 512 | 1024;
  diskKB: 64 | 128 | 256;
  resolution: "320x200" | "400x240" | "480x270";
  dpi: string;
};

function freshDraft(name: string): Draft {
  return {
    name,
    ramKB: 256,
    diskKB: 64,
    resolution: "320x200",
    dpi: "160",
  };
}

function draftToProfile(draft: Draft): { profile: Profile } | { error: string } {
  const name = draft.name.trim();
  if (!name || name.length > 32) return { error: "Name must be 1–32 characters." };
  if (!/^-?\d+$/.test(draft.dpi.trim()))
    return { error: "DPI must be a whole number from 72 to 480." };
  const dpi = Number(draft.dpi);
  if (dpi < 72 || dpi > 480) return { error: "DPI must be a whole number from 72 to 480." };
  const size = {
    "320x200": { width: 320 as const, height: 200 as const },
    "400x240": { width: 400 as const, height: 240 as const },
    "480x270": { width: 480 as const, height: 270 as const },
  }[draft.resolution];
  return {
    profile: {
      id: newId(),
      name,
      backend: "lattice",
      arch: "rv32",
      cpus: 1,
      ramKB: draft.ramKB,
      diskKB: draft.diskKB,
      width: size.width,
      height: size.height,
      dpi,
      createdAt: Date.now(),
    },
  };
}

export function App() {
  const snap = useLab();
  const desktop = useDesktop();
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const displayRef = useRef<HTMLImageElement>(null);
  const consoleRef = useRef<HTMLPreElement>(null);
  const sheetRef = useRef(false);
  const [panel, setPanel] = useState<PanelId>("machine");
  const [sheet, setSheet] = useState(false);
  const [creating, setCreating] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{ text: string; focusId: string | null } | null>(
    null,
  );
  const [copyMessage, setCopyMessage] = useState<string | null>(null);
  const focus = snap.instances.find((item) => item.id === snap.focusId) ?? null;
  const profile = snap.profiles.find((item) => item.id === focus?.profileId) ?? null;
  const [edit, setEdit] = useState<Profile | null>(null);
  if ((profile?.id ?? null) !== (edit?.id ?? null))
    setEdit(profile ? structuredClone(profile) : null);

  const mobileSheet = sheet && !desktop;
  sheetRef.current = mobileSheet;

  useEffect(() => {
    if (!mobileSheet) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeButtonRef.current?.focus();
    return () => {
      if (previous?.isConnected && previous.getClientRects().length > 0) previous.focus();
    };
  }, [mobileSheet]);

  useEffect(() => {
    if (!copyMessage) return;
    const timer = window.setTimeout(() => setCopyMessage(null), 3000);
    return () => window.clearTimeout(timer);
  }, [copyMessage]);

  useEffect(() => {
    void lab.start();
  }, []);

  useEffect(() => {
    const img = displayRef.current;
    if (!img) return;
    const scratch = document.createElement("canvas");
    const ctx = scratch.getContext("2d", { alpha: false });
    let shown: Cpu | null = null;
    return lab.addPresenter((cpu) => {
      if (!ctx || !cpu) return;
      if (
        cpu === shown &&
        !cpu.fbDirty &&
        scratch.width === cpu.width &&
        scratch.height === cpu.height &&
        img.src
      )
        return;
      shown = cpu;
      cpu.fbDirty = false;
      if (scratch.width !== cpu.width) scratch.width = cpu.width;
      if (scratch.height !== cpu.height) scratch.height = cpu.height;
      const image = ctx.createImageData(cpu.width, cpu.height);
      image.data.set(cpu.fb);
      ctx.putImageData(image, 0, 0);
      img.src = scratch.toDataURL();
    });
  }, []);

  useEffect(() => {
    const el = consoleRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [snap.consoleText]);

  useEffect(() => {
    setConfirmReset(false);
    setConfirmDelete(false);
    setActionError(null);
  }, [snap.focusId]);

  useEffect(() => {
    const last: Record<number, number> = {};
    const special = (code: number) => {
      const now = Date.now();
      if (now - (last[code] ?? 0) < 40) return;
      last[code] = now;
      lab.key(code);
    };
    const onKey = (event: KeyboardEvent) => {
      if (sheetRef.current) {
        if (event.key === "Escape") setSheet(false);
        return;
      }
      const tag = (event.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "Enter") special(13);
      else if (event.key === "Backspace") special(8);
      else if (event.key === "Escape") special(27);
      else if (event.key.length === 1) {
        event.preventDefault();
        lab.key(event.key.charCodeAt(0) & 0xff);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const status = focus?.status ?? "stopped";
  const powered = status !== "stopped";

  function openCreate() {
    setFormError(null);
    setActionError(null);
    setCreating(true);
    setSheet(true);
    setPanel("machine");
  }

  function onPointer(event: PointerEvent<HTMLImageElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    const x = Math.floor(((event.clientX - rect.left) / rect.width) * snap.width);
    const y = Math.floor(((event.clientY - rect.top) / rect.height) * snap.height);
    lab.pointer(x, y, (event.buttons & 1) !== 0 ? 1 : 0);
  }

  async function panelAction(action: () => void | Promise<void>) {
    const initial = lab.getSnapshot();
    const previous = new Set(initial.logs.map((line) => line.id));
    setActionError(null);
    await action();
    const current = lab.getSnapshot();
    const problem = current.logs.find(
      (line) => !previous.has(line.id) && (line.level === "error" || line.level === "warn"),
    );
    if (problem) setActionError({ text: problem.text, focusId: current.focusId });
  }

  async function onDropFile(file: File | undefined) {
    if (!file) return;
    setActionError(null);
    const target = lab.getSnapshot().focusId;
    try {
      const data = new Uint8Array(await file.arrayBuffer());
      if (lab.getSnapshot().focusId !== target) return;
      await panelAction(() => lab.importFile(file.name, data));
    } catch {
      setActionError({ text: "Could not read that file.", focusId: target });
    }
  }

  async function copyText(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopyMessage("Copied");
    } catch {
      setCopyMessage("Could not copy. Select the text to copy it manually.");
    }
  }

  const visibleActionError =
    actionError && actionError.focusId === snap.focusId ? actionError.text : null;

  const panelBody = (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto px-4 pb-4">
      {creating ? (
        <CreateForm
          existing={snap.profiles.map((item) => item.name)}
          error={formError}
          onCancel={() => setCreating(false)}
          onCreate={(draft) => {
            const built = draftToProfile(draft);
            if ("error" in built) {
              setFormError(built.error);
              return;
            }
            if (
              snap.profiles.some(
                (item) => item.name.toLowerCase() === built.profile.name.toLowerCase(),
              )
            ) {
              setFormError("A machine with that name already exists.");
              return;
            }
            if (!lab.create(built.profile)) return;
            setCreating(false);
            setFormError(null);
            setSheet(false);
          }}
        />
      ) : (
        <>
          <div className="grid grid-cols-4 gap-2" role="tablist" aria-label="Details">
            {(
              [
                ["machine", "Machine"],
                ["disk", "Disk"],
                ["log", "Log"],
                ["lattice", "Lattice"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={panel === id}
                className={cn("btn btn-tight", panel === id ? "btn-primary" : "btn-line")}
                onClick={() => {
                  setActionError(null);
                  setPanel(id);
                }}
              >
                {label}
              </button>
            ))}
          </div>
          {panel !== "log" && (visibleActionError || (mobileSheet && focus?.error)) ? (
            <p role="alert" className="text-sm text-danger">
              {visibleActionError ?? focus?.error}
            </p>
          ) : null}
          {panel === "machine" && profile && edit && focus ? (
            <MachinePanel
              key={profile.id}
              runAction={panelAction}
              snap={snap}
              edit={edit}
              setEdit={setEdit}
              status={status}
              confirmDelete={confirmDelete}
              setConfirmDelete={setConfirmDelete}
            />
          ) : null}
          {panel === "machine" && !profile ? (
            <p className="text-sm text-muted">No machine yet.</p>
          ) : null}
          {panel === "disk" ? (
            <DiskPanel
              snap={snap}
              onFile={(file) => void onDropFile(file)}
              runAction={panelAction}
            />
          ) : null}
          {panel === "log" ? <LogPanel snap={snap} /> : null}
          {panel === "lattice" ? <LatticePanel snap={snap} profile={profile} /> : null}
        </>
      )}
    </div>
  );

  return (
    <div className="omniemu-container flex h-full overflow-hidden bg-bg text-fg">
      <div className="sr-only" aria-live="polite">
        {snap.logs[0]?.text ?? ""}
      </div>
      <section className="flex min-h-0 min-w-0 flex-1 flex-col" inert={mobileSheet}>
        <header className="safe-x pt-safe flex h-auto min-h-14 shrink-0 items-center gap-3 py-2">
          <h1 className="shrink-0 text-lg font-medium tracking-tight">OmniEmu</h1>
          <label className="sr-only" htmlFor="machine">
            Machine
          </label>
          <select
            id="machine"
            className="field min-w-0 flex-1"
            value={snap.focusId ?? ""}
            onChange={(event) => lab.focus(event.target.value)}
          >
            {snap.instances.length === 0 ? <option value="">No machines</option> : null}
            {snap.instances.map((item) => {
              const named = snap.profiles.find((row) => row.id === item.profileId);
              return (
                <option key={item.id} value={item.id}>
                  {named?.name ?? "Machine"} · {STATUS_LABEL[item.status]}
                </option>
              );
            })}
          </select>
          <Button icon variant="line" aria-label="New machine" onClick={openCreate}>
            <Plus className="size-4" />
          </Button>
        </header>

        <div className="safe-x min-h-0 flex-1 flex flex-col gap-3 pb-3">
          <div className="rounded-xl bg-elevated p-2">
            <div className="mb-2 flex items-center justify-between px-1">
              <p className="text-xs text-muted">Display</p>
              <p className="font-mono text-xs text-muted tabular-nums">
                {snap.width}×{snap.height} · {snap.dpi} dpi
              </p>
            </div>
            <div
              className="relative overflow-hidden rounded-lg bg-bg"
              onDragOver={(event) => {
                event.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDragOver(false);
                void onDropFile(event.dataTransfer.files[0]);
              }}
            >
              <img
                ref={displayRef}
                className="display"
                style={{
                  ["--guest-w" as string]: String(snap.width),
                  ["--guest-h" as string]: String(snap.height),
                }}
                width={snap.width}
                height={snap.height}
                alt={`Guest display, ${snap.width} by ${snap.height}`}
                onPointerDown={(event) => {
                  event.currentTarget.setPointerCapture(event.pointerId);
                  onPointer(event);
                }}
                onPointerMove={onPointer}
                onPointerUp={onPointer}
                onPointerCancel={onPointer}
              />
              {status === "stopped" ? (
                <div className="absolute inset-0 flex items-center justify-center bg-bg">
                  <p className="text-sm text-muted">
                    {snap.ready ? "Powered off" : "Starting the hart"}
                  </p>
                </div>
              ) : null}
              {status === "paused" ? (
                <p className="absolute left-2 top-2 rounded-sm bg-elevated px-2 py-1 text-xs text-fg">
                  Paused
                </p>
              ) : null}
              {dragOver ? (
                <div className="absolute inset-0 flex items-center justify-center bg-bg/90">
                  <p className="text-sm text-fg">Release to copy onto the disk</p>
                </div>
              ) : null}
            </div>
          </div>

          <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-2">
            <div className="flex min-h-0 flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs text-muted">Text buffer</p>
                <p role="status" className="text-xs text-muted">
                  {copyMessage ?? ""}
                </p>
              </div>
              <pre
                ref={consoleRef}
                aria-label="Guest text buffer"
                className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-elevated p-2 font-mono text-sm leading-5 text-fg"
              >
                {snap.consoleText ||
                  (status === "stopped"
                    ? snap.ready
                      ? "Power on, then type help."
                      : "Starting the hart."
                    : "")}
              </pre>
              <KeyField />
            </div>

            {profile ? (
              <div className="flex min-h-0 flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="guest-source" className="text-xs text-muted">
                    Source
                  </label>
                  <Button
                    variant="primary"
                    className="h-8 px-3 text-xs"
                    disabled={!focus || focus.busy || status === "stopped"}
                    onClick={() => void lab.runSource(snap.source)}
                  >
                    <Play className="size-3.5" />
                    Run
                  </Button>
                </div>
                <textarea
                  id="guest-source"
                  aria-label="Guest source"
                  className="field min-h-0 flex-1 resize-none py-2 font-mono text-xs leading-5"
                  spellCheck={false}
                  autoCapitalize="none"
                  autoCorrect="off"
                  value={snap.source}
                  onChange={(event) => lab.setSource(event.target.value)}
                  aria-invalid={snap.assembleError ? true : undefined}
                  aria-describedby={snap.assembleError ? "source-error" : undefined}
                />
                {snap.assembleError ? (
                  <p
                    id="source-error"
                    role="alert"
                    className="rounded-md bg-elevated px-2 py-1.5 font-mono text-xs text-danger"
                  >
                    {snap.assembleError.line !== null ? `Line ${snap.assembleError.line}: ` : ""}
                    {snap.assembleError.message}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>

          {confirmReset ? (
            <p className="text-xs text-muted">
              Reset reboots the hart. The disk stays. Press reset again.
            </p>
          ) : null}
          {!mobileSheet && (focus?.error || (!desktop && visibleActionError)) ? (
            <p role="alert" className="text-sm text-danger">
              {focus?.error ?? visibleActionError}
            </p>
          ) : null}

          <div className="safe-b flex gap-2">
            <Button
              icon
              variant={powered ? "line" : "primary"}
              aria-label={powered ? "Power off" : "Power on"}
              title={powered ? "Power off" : "Power on"}
              disabled={Boolean(focus?.busy)}
              onClick={() => void lab.power()}
            >
              <Power className="size-4" />
            </Button>
            <Button
              icon
              aria-label={status === "paused" ? "Resume" : "Pause"}
              disabled={!profile || (status !== "running" && status !== "paused")}
              onClick={() => lab.pause()}
            >
              {status === "paused" ? <Play className="size-4" /> : <Pause className="size-4" />}
            </Button>
            <Button
              icon
              aria-label="Snapshot"
              disabled={!profile || status === "stopped"}
              onClick={() => void lab.snapshot()}
            >
              <Camera className="size-4" />
            </Button>
            <Button
              icon
              aria-label={confirmReset ? "Confirm reset" : "Reset"}
              disabled={!profile || Boolean(focus?.busy)}
              onClick={() => {
                if (!confirmReset) {
                  setConfirmReset(true);
                  return;
                }
                setConfirmReset(false);
                void lab.reset();
              }}
            >
              <RotateCcw className="size-4" />
            </Button>
            <Button
              icon
              className="only-mobile"
              aria-label="Details"
              onClick={() => {
                setCreating(false);
                setSheet(true);
              }}
            >
              <SlidersHorizontal className="size-4" />
            </Button>
            <Button
              icon
              aria-label="Copy text buffer"
              onClick={() => void copyText(snap.consoleText)}
            >
              <Copy className="size-4" />
            </Button>
          </div>
        </div>
      </section>

      {desktop ? (
        <aside
          aria-label="Machine details"
          className="hidden min-h-0 w-96 shrink-0 flex-col border-l border-line md:flex"
        >
          {panelBody}
        </aside>
      ) : sheet ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Machine details"
          className="only-mobile fixed inset-0 z-20 flex-col bg-bg safe-b"
        >
          <div className="safe-x pt-safe flex h-auto min-h-14 items-center justify-between py-2">
            <p className="text-sm font-medium">Details</p>
            <Button ref={closeButtonRef} variant="ghost" onClick={() => setSheet(false)}>
              Close
            </Button>
          </div>
          {panelBody}
        </div>
      ) : null}
    </div>
  );
}

function KeyField() {
  const ref = useRef<HTMLInputElement>(null);
  const last = useRef<Record<number, number>>({});
  const fromKey = useRef(false);
  function special(code: number) {
    const now = Date.now();
    if (now - (last.current[code] ?? 0) < 40) return;
    last.current[code] = now;
    lab.key(code);
  }
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const mark = () => {
      fromKey.current = true;
      queueMicrotask(() => {
        fromKey.current = false;
      });
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "Enter") {
        event.preventDefault();
        mark();
        special(13);
      } else if (event.key === "Backspace") {
        event.preventDefault();
        mark();
        special(8);
      } else if (event.key === "Escape") {
        event.preventDefault();
        mark();
        special(27);
      } else if (event.key.length === 1) {
        event.preventDefault();
        mark();
        lab.paste(event.key);
      }
    };
    const onBefore = (event: InputEvent) => {
      if (fromKey.current) {
        event.preventDefault();
        return;
      }
      if (event.inputType === "insertFromPaste" || event.inputType === "insertFromDrop") {
        event.preventDefault();
        return;
      }
      if (event.inputType === "insertLineBreak" || event.data === "\n") {
        event.preventDefault();
        special(13);
        return;
      }
      if (event.inputType.startsWith("delete")) {
        event.preventDefault();
        special(8);
        return;
      }
      if (event.data) {
        event.preventDefault();
        lab.paste(event.data);
      }
    };
    const onPaste = (event: ClipboardEvent) => {
      event.preventDefault();
      lab.paste(event.clipboardData?.getData("text") ?? "");
    };
    el.addEventListener("keydown", onKey);
    el.addEventListener("beforeinput", onBefore);
    el.addEventListener("paste", onPaste);
    return () => {
      el.removeEventListener("keydown", onKey);
      el.removeEventListener("beforeinput", onBefore);
      el.removeEventListener("paste", onPaste);
    };
  }, []);
  return (
    <input
      ref={ref}
      className="field"
      aria-label="Keys to the guest"
      placeholder="Type to the guest"
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      enterKeyHint="send"
      value=""
      onChange={() => undefined}
    />
  );
}

function profileError(profile: Profile): string | null {
  const name = profile.name.trim();
  if (!name || name.length > 32) return "Name must be 1–32 characters.";
  if (!Number.isInteger(profile.dpi) || profile.dpi < 72 || profile.dpi > 480) {
    return "DPI must be a whole number from 72 to 480.";
  }
  return null;
}

function FieldLabel({ children, htmlFor }: { children: string; htmlFor: string }) {
  return (
    <label htmlFor={htmlFor} className="text-xs text-muted">
      {children}
    </label>
  );
}

type RunAction = (action: () => void | Promise<void>) => Promise<void>;

function MachinePanel({
  runAction,
  snap,
  edit,
  setEdit,
  status,
  confirmDelete,
  setConfirmDelete,
}: {
  runAction: RunAction;
  snap: LabSnap;
  edit: Profile;
  setEdit: (profile: Profile) => void;
  status: MachineStatus;
  confirmDelete: boolean;
  setConfirmDelete: (value: boolean) => void;
}) {
  const live = status === "running" || status === "paused";
  const [localError, setLocalError] = useState<string | null>(null);
  const [dpiText, setDpiText] = useState(String(edit.dpi));
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <span className={cn("size-2 rounded-full", dotClass(status))} />
        <p className="text-sm">{STATUS_LABEL[status]}</p>
        <p className="ml-auto font-mono text-xs text-muted tabular-nums">
          {snap.instances.find((item) => item.id === snap.focusId)?.mips.toFixed(2) ?? "0.00"} MIPS
        </p>
      </div>
      <dl className="grid grid-cols-2 gap-2 font-mono text-xs text-muted tabular-nums">
        <div>
          <dt>pc</dt>
          <dd className="text-fg">{hex32(snap.pc)}</dd>
        </div>
        <div>
          <dt>sp</dt>
          <dd className="text-fg">{hex32(snap.sp)}</dd>
        </div>
        <div>
          <dt>cycles</dt>
          <dd className="text-fg">
            {snap.instances.find((item) => item.id === snap.focusId)?.cycles ?? 0}
          </dd>
        </div>
        <div>
          <dt>hart</dt>
          <dd className="text-fg">M-mode · 1</dd>
        </div>
      </dl>
      <FieldLabel htmlFor="edit-name">Name</FieldLabel>
      <input
        id="edit-name"
        className="field"
        value={edit.name}
        maxLength={32}
        onChange={(event) => setEdit({ ...edit, name: event.target.value })}
      />
      <>
        <FieldLabel htmlFor="edit-ram">Memory</FieldLabel>
        <select
          id="edit-ram"
          className="field"
          disabled={live}
          value={edit.ramKB}
          onChange={(event) =>
            setEdit({ ...edit, ramKB: Number(event.target.value) as typeof edit.ramKB })
          }
        >
          {[128, 256, 512, 1024].map((kb) => (
            <option key={kb} value={kb}>
              {kb} KB
            </option>
          ))}
        </select>
        <FieldLabel htmlFor="edit-res">Display</FieldLabel>
        <select
          id="edit-res"
          className="field"
          disabled={live}
          value={`${edit.width}x${edit.height}`}
          onChange={(event) => {
            const [w] = event.target.value.split("x").map(Number);
            if (w === 320) setEdit({ ...edit, width: 320, height: 200 });
            else if (w === 400) setEdit({ ...edit, width: 400, height: 240 });
            else setEdit({ ...edit, width: 480, height: 270 });
          }}
        >
          <option value="320x200">320×200</option>
          <option value="400x240">400×240</option>
          <option value="480x270">480×270</option>
        </select>
        <FieldLabel htmlFor="edit-disk">Disk</FieldLabel>
        <select
          id="edit-disk"
          className="field"
          disabled={live}
          value={edit.diskKB}
          onChange={(event) =>
            setEdit({ ...edit, diskKB: Number(event.target.value) as typeof edit.diskKB })
          }
        >
          {[64, 128, 256].map((kb) => (
            <option key={kb} value={kb}>
              {kb} KB
            </option>
          ))}
        </select>
        <p className="text-xs text-muted">
          RV32I plus multiply and divide. No MMU, no interrupts. {snap.executing} of 2 harts
          stepping. {snap.residentKB} of 2048 KB held, including paused and halted machines.
        </p>
      </>
      <>
        <FieldLabel htmlFor="edit-dpi">DPI label</FieldLabel>
        <input
          id="edit-dpi"
          className="field"
          inputMode="numeric"
          value={dpiText}
          onChange={(event) => {
            setDpiText(event.target.value);
          }}
        />
      </>
      {localError ? (
        <p role="alert" className="text-sm text-danger">
          {localError}
        </p>
      ) : null}
      <Button
        variant="primary"
        onClick={() => {
          const problem = profileError({
            ...edit,
            name: edit.name.trim(),
            dpi: /^-?\d+$/.test(dpiText.trim()) ? Number(dpiText) : NaN,
          });
          if (problem) {
            setLocalError(problem);
            return;
          }
          setLocalError(null);
          const next = { ...edit, name: edit.name.trim(), dpi: Number(dpiText) };
          setEdit(next);
          void runAction(() => lab.apply(next));
        }}
      >
        Save
      </Button>
      <Button
        variant="danger"
        onClick={() => {
          if (!confirmDelete) {
            setConfirmDelete(true);
            return;
          }
          if (snap.focusId) void lab.remove(snap.focusId);
        }}
      >
        <Trash2 className="size-4" />
        {confirmDelete ? "Confirm delete" : "Delete machine"}
      </Button>
      <div className="flex flex-col gap-2">
        <p className="text-xs text-muted">Snapshots</p>
        {snap.snaps.length === 0 ? <p className="text-sm text-muted">No snapshots yet.</p> : null}
        {snap.snaps.map((item) => (
          <div key={item.id} className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm">{item.name}</p>
              <p className="font-mono text-xs text-muted">{clock(item.t)}</p>
            </div>
            <Button onClick={() => void runAction(() => lab.restore(item.id))}>Restore</Button>
            <Button
              icon
              aria-label={`Delete ${item.name}`}
              onClick={() => void runAction(() => lab.deleteSnap(item.id))}
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
        ))}
      </div>
    </div>
  );
}

function DiskPanel({
  snap,
  onFile,
  runAction,
}: {
  snap: LabSnap;
  onFile: (file: File | undefined) => void;
  runAction: RunAction;
}) {
  return (
    <div className="flex flex-col gap-3">
      <label className="btn btn-line">
        <Upload className="size-4" />
        Copy file to disk
        <input
          className="sr-only"
          type="file"
          onChange={(event) => {
            onFile(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
      </label>
      {snap.files.length === 0 ? (
        <p className="text-sm text-muted">The directory is empty.</p>
      ) : null}
      {snap.files.map((file) => (
        <div key={file.name} className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <p className="truncate font-mono text-sm">{file.name}</p>
            <p className="font-mono text-xs text-muted tabular-nums">{file.size} bytes</p>
          </div>
          <Button
            icon
            aria-label={`Save ${file.name}`}
            onClick={() => downloadGuestFile(file.name)}
          >
            <Download className="size-4" />
          </Button>
          <Button
            icon
            aria-label={`Remove ${file.name}`}
            onClick={() => void runAction(() => lab.deleteFile(file.name))}
          >
            <Trash2 className="size-4" />
          </Button>
        </div>
      ))}
      <p className="text-xs text-muted">
        Drop a file on the display, or type ls and cat in the guest. rm works there too.
      </p>
    </div>
  );
}

function LogPanel({ snap }: { snap: LabSnap }) {
  return (
    <div className="flex flex-col gap-3">
      <Button onClick={() => lab.clearLogs()} disabled={snap.logs.length === 0}>
        Clear log
      </Button>
      {snap.logs.length === 0 ? <p className="text-sm text-muted">No log lines yet.</p> : null}
      <ul className="flex flex-col gap-2">
        {snap.logs.map((line) => (
          <li key={line.id} className="text-sm">
            <span className="font-mono text-xs text-muted">{clock(line.t)} </span>
            <span
              className={
                line.level === "error"
                  ? "text-danger"
                  : line.level === "warn"
                    ? "text-muted"
                    : "text-fg"
              }
            >
              {line.text}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function downloadGuestFile(name: string) {
  const data = lab.exportFile(name);
  if (!data) return;
  const url = URL.createObjectURL(new Blob([Uint8Array.from(data)]));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function LatticePanel({ snap, profile }: { snap: LabSnap; profile: Profile | null }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-fg">
        Every machine is a Lattice hart: an RV32I interpreter with the M extension (multiply and
        divide) that runs inside this page.
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-muted">
        <li>Machine-mode only. No MMU, no interrupts, no operating system.</li>
        <li>
          Devices: a framebuffer blitter with an 8×8 font, a keyboard, a pointer, a millisecond
          timer, and a sector disk.
        </li>
        <li>
          Cinder, the built-in monitor, boots on power on and on Reset. It understands help, ls,
          cat, peek, and more.
        </li>
        <li>
          Write your own RV32 assembly in Source and press Run to load it onto the focused hart.
        </li>
        <li>
          Limits: {snap.executing} of 2 harts stepping, {snap.residentKB} of 2048 KB of guest RAM
          held, including paused and halted machines.
        </li>
      </ul>
      {profile ? (
        <p className="font-mono text-xs text-muted tabular-nums">
          {profile.name}: {profile.ramKB} KB RAM · {profile.diskKB} KB disk · {profile.width}×
          {profile.height} · {profile.dpi} dpi
        </p>
      ) : null}
    </div>
  );
}

function CreateForm({
  existing,
  error,
  onCancel,
  onCreate,
}: {
  existing: string[];
  error: string | null;
  onCancel: () => void;
  onCreate: (draft: Draft) => void;
}) {
  const [draft, setDraft] = useState<Draft>(() => freshDraft(suggestMachineName(existing)));
  function submit(event: FormEvent) {
    event.preventDefault();
    onCreate(draft);
  }
  return (
    <form className="flex flex-col gap-3" onSubmit={submit}>
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium">New machine</p>
        <Button variant="ghost" onClick={onCancel}>
          Back
        </Button>
      </div>
      <FieldLabel htmlFor="new-name">Name</FieldLabel>
      <input
        id="new-name"
        className="field"
        value={draft.name}
        maxLength={32}
        onChange={(event) => setDraft({ ...draft, name: event.target.value })}
      />
      <>
        <FieldLabel htmlFor="new-ram">Memory</FieldLabel>
        <select
          id="new-ram"
          className="field"
          value={draft.ramKB}
          onChange={(event) =>
            setDraft({ ...draft, ramKB: Number(event.target.value) as Draft["ramKB"] })
          }
        >
          {[128, 256, 512, 1024].map((kb) => (
            <option key={kb} value={kb}>
              {kb} KB
            </option>
          ))}
        </select>
        <FieldLabel htmlFor="new-res">Display</FieldLabel>
        <select
          id="new-res"
          className="field"
          value={draft.resolution}
          onChange={(event) =>
            setDraft({ ...draft, resolution: event.target.value as Draft["resolution"] })
          }
        >
          <option value="320x200">320×200</option>
          <option value="400x240">400×240</option>
          <option value="480x270">480×270</option>
        </select>
        <FieldLabel htmlFor="new-disk">Disk</FieldLabel>
        <select
          id="new-disk"
          className="field"
          value={draft.diskKB}
          onChange={(event) =>
            setDraft({ ...draft, diskKB: Number(event.target.value) as Draft["diskKB"] })
          }
        >
          {[64, 128, 256].map((kb) => (
            <option key={kb} value={kb}>
              {kb} KB
            </option>
          ))}
        </select>
      </>
      <>
        <FieldLabel htmlFor="new-dpi">DPI label</FieldLabel>
        <input
          id="new-dpi"
          className="field"
          inputMode="numeric"
          value={draft.dpi}
          onChange={(event) => setDraft({ ...draft, dpi: event.target.value })}
        />
      </>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <Button variant="primary" type="submit">
        Create machine
      </Button>
    </form>
  );
}
