import assert from "node:assert/strict";
import { Asm } from "./asm.ts";
import { assemble, STARTER_SOURCE } from "./assemble.ts";
import { Cpu, imageProblem } from "./cpu.ts";
import { listDisk, packDisk, removeFile, seedDisk, upsertFile } from "./disk.ts";
import { getFirmware } from "./firmware.ts";
import { readConsole } from "./console.ts";
import { DEV, RAM_BASE, X, splitImm } from "./layout.ts";
import { mergeSnapIndex, parseAssembleError, type SnapMeta } from "./lab.ts";
import { canStart, normalizeLatticeProfile, suggestMachineName } from "./profiles.ts";
import { migrateSavedState } from "./saved-state.ts";

function boot(keys = "", ramKB = 256) {
  const cpu = new Cpu({
    ramKB,
    width: 320,
    height: 200,
    disk: seedDisk(64 * 1024),
    firmware: getFirmware(),
  });
  cpu.pushText(keys);
  cpu.setClock(true);
  cpu.run(4_000_000);
  return cpu;
}

function tiny(build: (a: Asm) => void, budget = 200): Cpu {
  const asm = new Asm();
  build(asm);
  const bytes = asm.finish();
  const symbols = new Map<string, number>();
  for (const [name, offset] of asm.labels) symbols.set(name, RAM_BASE + offset);
  const cpu = new Cpu({
    ramKB: 64,
    width: 64,
    height: 64,
    disk: seedDisk(2048),
    firmware: { bytes, symbols },
  });
  cpu.run(budget);
  return cpu;
}

const tests: Array<[string, () => void]> = [];
function test(name: string, fn: () => void) {
  tests.push([name, fn]);
}

test("splitImm covers lui boundaries", () => {
  for (const imm of [0, 10, -1, 0x10000000, 0x80000000, 0xd7dce3, 0x314b5344]) {
    const { hi, lo } = splitImm(imm);
    const rebuilt = ((hi << 12) + lo) | 0;
    assert.equal(rebuilt, imm | 0, imm.toString(16));
  }
});

test("countdown loop and halt", () => {
  const cpu = tiny((a) => {
    a.li(X.t0, 5);
    a.li(X.t1, 0);
    a.label("loop");
    a.beq(X.t0, X.zero, "done");
    a.addi(X.t1, X.t1, 1);
    a.addi(X.t0, X.t0, -1);
    a.j("loop");
    a.label("done");
    a.li(X.t2, DEV.HALT);
    a.li(X.t3, 1);
    a.sw(X.t3, 0, X.t2);
    a.j("done");
  });
  assert.equal(cpu.trap, null);
  assert.equal(cpu.halted, true);
  assert.equal(cpu.reg[X.t1], 5);
});

test("M extension multiply high and divide by zero", () => {
  const cpu = tiny((a) => {
    a.li(X.t0, -1);
    a.li(X.t1, 2);
    a.mulh(X.t2, X.t0, X.t1);
    a.mulhu(X.t3, X.t0, X.t1);
    a.mulhsu(X.t4, X.t0, X.t1);
    a.div(X.t5, X.t1, X.zero);
    a.divu(X.t6, X.t1, X.zero);
    a.li(X.a0, DEV.HALT);
    a.li(X.a1, 1);
    a.sw(X.a1, 0, X.a0);
  });
  assert.equal(cpu.trap, null, cpu.trap ?? "");
  assert.equal(cpu.reg[X.t2], 0xffffffff);
  assert.equal(cpu.reg[X.t3], 1);
  assert.equal(cpu.reg[X.t4], 0xffffffff);
  assert.equal(cpu.reg[X.t5], 0xffffffff);
  assert.equal(cpu.reg[X.t6], 0xffffffff);
});

test("stride sampling misses a pixel the blitter marks dirty", () => {
  const cpu = tiny((a) => {
    a.li(X.t0, DEV.BLIT_X);
    a.li(X.t1, 1);
    a.sw(X.t1, 0, X.t0);
    a.li(X.t0, DEV.BLIT_Y);
    a.sw(X.zero, 0, X.t0);
    a.li(X.t0, DEV.BLIT_COLOR);
    a.li(X.t1, 0xd7dce3);
    a.sw(X.t1, 0, X.t0);
    a.li(X.t0, DEV.BLIT_W);
    a.li(X.t1, 1);
    a.sw(X.t1, 0, X.t0);
    a.li(X.t0, DEV.BLIT_H);
    a.li(X.t1, 1);
    a.sw(X.t1, 0, X.t0);
    a.li(X.t0, DEV.BLIT_OP);
    a.li(X.t1, 1);
    a.sw(X.t1, 0, X.t0);
    a.li(X.t0, DEV.HALT);
    a.sw(X.t1, 0, X.t0);
  });
  assert.equal(cpu.trap, null, cpu.trap ?? "");
  assert.equal(cpu.fbDirty, true);
  const o = 4;
  assert.ok((cpu.fb[o] ?? 0) > 0);
  const blank = new Uint8ClampedArray(cpu.fb.length);
  const poked = blank.slice();
  poked[1] = 255;
  assert.equal(hashStride(blank), hashStride(poked));
});

test("snapshot image rejects a disk that does not match", () => {
  const cpu = tiny((a) => {
    a.li(X.t0, DEV.HALT);
    a.li(X.t1, 1);
    a.sw(X.t1, 0, X.t0);
  });
  const image = cpu.capture();
  assert.equal(imageProblem(image, { ramBytes: image.ram.length, width: 64, height: 64, diskBytes: image.disk.length }), null);
  image.disk = image.disk.slice(0, 512);
  assert.match(
    imageProblem(image, { ramBytes: image.ram.length, width: 64, height: 64, diskBytes: 2048 }) ?? "",
    /disk/,
  );
});

function hashStride(fb: Uint8ClampedArray): number {
  let hash = 2166136261;
  for (let i = 0; i < fb.length; i += 17) hash = Math.imul(hash ^ (fb[i] ?? 0), 16777619);
  return hash >>> 0;
}

test("jal returns and la sees a label", () => {
  const cpu = tiny((a) => {
    a.call("child");
    a.la(X.t2, "mark");
    a.j("stop");
    a.label("child");
    a.li(X.t1, 42);
    a.ret();
    a.label("mark");
    a.j("stop");
    a.label("stop");
    a.li(X.t0, DEV.HALT);
    a.li(X.t3, 1);
    a.sw(X.t3, 0, X.t0);
    a.j("stop");
  });
  assert.equal(cpu.trap, null, cpu.trap ?? "");
  assert.equal(cpu.reg[X.t1], 42);
  assert.equal(cpu.reg[X.t2], cpu.sym("mark"));
});

test("blitter paints a pixel", () => {
  const cpu = tiny((a) => {
    a.li(X.t0, DEV.BLIT_X);
    a.li(X.t1, 2);
    a.sw(X.t1, 0, X.t0);
    a.li(X.t0, DEV.BLIT_Y);
    a.li(X.t1, 3);
    a.sw(X.t1, 0, X.t0);
    a.li(X.t0, DEV.BLIT_COLOR);
    a.li(X.t1, 0xd7dce3);
    a.sw(X.t1, 0, X.t0);
    a.li(X.t0, DEV.BLIT_CH);
    a.li(X.t1, 0x41);
    a.sw(X.t1, 0, X.t0);
    a.li(X.t0, DEV.HALT);
    a.li(X.t1, 1);
    a.sw(X.t1, 0, X.t0);
  });
  assert.equal(cpu.trap, null, cpu.trap ?? "");
  let lit = 0;
  for (let y = 3; y < 11; y++) {
    for (let x = 2; x < 10; x++) {
      const o = (y * 64 + x) * 4;
      lit += (cpu.fb[o] ?? 0) + (cpu.fb[o + 1] ?? 0) + (cpu.fb[o + 2] ?? 0);
    }
  }
  assert.ok(lit > 0, "glyph should light pixels");
});

test("firmware boots and answers help, ls, cat, rm, peek", () => {
  const banner = readConsole(boot(""));
  assert.match(banner, /Cinder monitor/);
  const cpu = boot("help\nls\ncat README.TXT\nrm NOTES.TXT\nls\npeek 80000000\necho hi\n");
  assert.equal(cpu.trap, null, cpu.trap ?? "");
  const text = readConsole(cpu);
  assert.match(text, /peek {3}read a hex word/);
  assert.match(text, /README\.TXT/);
  assert.match(text, /Lattice disk\./);
  assert.match(text, /removed/);
  assert.match(text, /hi/);
  const files = listDisk(cpu.disk).map((file) => file.name);
  assert.deepEqual(files, ["README.TXT"]);
  const peeked = text.split("\n").find((line) => /^[0-9a-f]{8}$/.test(line));
  assert.ok(peeked, text);
  assert.equal(parseInt(peeked!, 16), cpu.readU32(RAM_BASE));
  let light = 0;
  for (let i = 0; i < cpu.fb.length; i += 4) {
    if ((cpu.fb[i] ?? 0) > 80) light++;
  }
  assert.ok(light > 20, "display should contain glyphs");
});

test("pointer click is reported by the guest", () => {
  const cpu = boot("");
  cpu.setPointer(20, 30, 1);
  cpu.run(500_000);
  assert.match(readConsole(cpu), /pointer 20 30/);
});

test("snapshot restore keeps registers and disk edits", () => {
  const cpu = boot("echo saved\n");
  const image = cpu.capture();
  cpu.pushText("echo later\n");
  cpu.run(500_000);
  assert.match(readConsole(cpu), /later/);
  cpu.restore(image);
  cpu.setClock(true);
  assert.match(readConsole(cpu), /saved/);
  assert.doesNotMatch(readConsole(cpu), /later/);
});

test("disk upsert rejects names that do not fit and keeps the catalog", () => {
  const disk = packDisk([{ name: "A.TXT", data: new Uint8Array([65]) }], 2048);
  upsertFile(disk, "B.TXT", new Uint8Array([66, 10]));
  assert.deepEqual(
    listDisk(disk).map((file) => file.name),
    ["A.TXT", "B.TXT"],
  );
  assert.equal(removeFile(disk, "A.TXT"), true);
  assert.deepEqual(
    listDisk(disk).map((file) => file.name),
    ["B.TXT"],
  );
  assert.throws(() => upsertFile(disk, "BIG.BIN", new Uint8Array(1800)));
});

test("resource limit counts paused ram", () => {
  assert.equal(canStart(2, 512, 256).ok, false);
  assert.equal(canStart(0, 2048, 256).ok, false);
  assert.equal(canStart(1, 256, 256).ok, true);
});

test("default names are unique and start with Cinder", () => {
  assert.equal(suggestMachineName([]), "Cinder");
  assert.equal(suggestMachineName(["Cinder"]), "Lattice 2");
  assert.equal(suggestMachineName(["cinder", "Lattice 2"]), "Lattice 3");
  assert.equal(suggestMachineName(["Lattice 2"]), "Cinder");
});

const lattice = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  backend: "lattice",
  arch: "rv32",
  cpus: 1,
  ramKB: 256,
  diskKB: 64,
  width: 320,
  height: 200,
  dpi: 160,
  createdAt: 1,
  ...extra,
});

test("saved state drops non-Lattice machines, their snapshots, and repairs focus", () => {
  const meta = {
    version: 1,
    profiles: [
      lattice("p-cinder", "Cinder"),
      { id: "p-mac", name: "Lattice 2", backend: "apple", target: "macos", cpus: 4, ramMB: 4096, createdAt: 2 },
      { id: "p-qemu", name: "Desk", backend: "qemu", arch: "x86_64", cpus: 2, ramMB: 2048, diskPath: "g.qcow2" },
      { id: "p-and", name: "Pixel", backend: "android", avd: "OmniEmu", skin: "1080x2400" },
    ],
    instances: [
      { id: "i-cinder", profileId: "p-cinder" },
      { id: "i-mac", profileId: "p-mac" },
      { id: "i-qemu", profileId: "p-qemu" },
      { id: "i-and", profileId: "p-and" },
    ],
    focusId: "i-mac",
    snaps: [
      { id: "s1", instanceId: "i-cinder", name: "snap a", t: 1 },
      { id: "s2", instanceId: "i-mac", name: "snap b", t: 2 },
    ],
  };
  const out = migrateSavedState(meta);
  assert.ok(out);
  assert.deepEqual(out.profiles.map((p) => p.name), ["Cinder"]);
  assert.deepEqual(out.instances, [{ id: "i-cinder", profileId: "p-cinder" }]);
  assert.equal(out.focusId, "i-cinder");
  assert.deepEqual(out.snaps.map((s) => s.id), ["s1"]);
  assert.deepEqual(out.droppedInstanceIds.sort(), ["i-and", "i-mac", "i-qemu"]);
  assert.deepEqual(out.droppedSnapIds, ["s2"]);
  assert.deepEqual(out.droppedNames, ["Lattice 2", "Desk", "Pixel"]);
  assert.equal(out.changed, true);

  // Only a macOS machine was saved: nothing remains, so the caller seeds Cinder.
  const onlyMac = migrateSavedState({
    version: 1,
    profiles: [{ id: "p-mac", name: "Lattice 2", backend: "apple", target: "macos" }],
    instances: [{ id: "i-mac", profileId: "p-mac" }],
    focusId: "i-mac",
    snaps: [],
  });
  assert.ok(onlyMac);
  assert.equal(onlyMac.instances.length, 0);
  assert.equal(onlyMac.focusId, null);

  // A clean Lattice-only list is unchanged.
  const clean = migrateSavedState({
    version: 1,
    profiles: [lattice("p1", "Cinder"), lattice("p2", "Lattice 2", { width: 480, height: 270 })],
    instances: [
      { id: "i1", profileId: "p1" },
      { id: "i2", profileId: "p2" },
    ],
    focusId: "i2",
    snaps: [{ id: "s1", instanceId: "i2", name: "snap", t: 1 }],
  });
  assert.ok(clean);
  assert.equal(clean.changed, false);
  assert.equal(clean.focusId, "i2");
  assert.equal(clean.profiles[1]!.width, 480);

  // Out-of-range Lattice fields fall back to defaults instead of breaking the display label.
  const repaired = normalizeLatticeProfile(lattice("p3", "Odd", { width: 1080, height: 2400, ramKB: 333 }));
  assert.ok(repaired);
  assert.equal(repaired.width, 320);
  assert.equal(repaired.height, 200);
  assert.equal(repaired.ramKB, 256);
  assert.equal(normalizeLatticeProfile({ id: "x", name: "Mac", backend: "apple" }), null);

  // Malformed saved values are rejected so the caller seeds a fresh machine.
  assert.equal(migrateSavedState(null), null);
  assert.equal(migrateSavedState({ version: 2, profiles: [] }), null);
  assert.equal(migrateSavedState("junk"), null);
});

test("assembly errors split into a line number and a message", () => {
  assert.deepEqual(parseAssembleError('line 3: unknown instruction "bogus"'), {
    line: 3,
    message: 'unknown instruction "bogus"',
  });
  assert.deepEqual(parseAssembleError("line 1: empty program"), { line: 1, message: "empty program" });
  assert.deepEqual(parseAssembleError("Could not load the image."), { line: null, message: "Could not load the image." });
  let message = "";
  try {
    assemble("nop\n\nbogus t0, t1, t2\n");
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }
  assert.equal(parseAssembleError(message).line, 3);
});

test("assembler compiles starter program and rejects bad syntax with line numbers", () => {
  const img = assemble(STARTER_SOURCE);
  assert.ok(img.bytes.length > 0);
  assert.equal(img.bytes.length % 4, 0);
  assert.ok(img.symbols.has("draw"));
  assert.ok(img.symbols.has("spin"));
  assert.ok(img.symbols.has("msg"));

  // Empty buffer is an error ("empty program")
  assert.throws(() => assemble("   \n# only comments\n"), /empty program/);

  // Bad mnemonic names the 1-based line
  assert.throws(() => assemble("nop\n\nbogus t0, t1, t2\n"), /line 3/i);

  // Branch to a missing label names the line and the label
  assert.throws(() => assemble("li t0, 1\nbeq t0, zero, nowhere\n"), /line 2.*nowhere|nowhere.*line 2/i);

  // Out-of-range immediate does not emit a word (throws)
  assert.throws(() => assemble("addi t0, zero, 4096\n"), /line 1.*out of range/i);
  assert.throws(() => assemble("slli t0, t1, 32\n"), /line 1.*out of range/i);
  assert.throws(() => assemble("lw t0, -2049(sp)\n"), /line 1.*out of range/i);

  // Duplicate label names the line
  assert.throws(() => assemble("a:\n  nop\na:\n  nop\n"), /line 3.*duplicate label/i);

  // .word and .space and .ascii escapes
  const dataImg = assemble('.word 0x12345678, -1\n.space buf, 6\n.ascii str, "a\\"\\nb\\0"\n');
  const view = new DataView(dataImg.bytes.buffer);
  assert.equal(view.getUint32(0, true), 0x12345678);
  assert.equal(view.getUint32(4, true), 0xffffffff);
  assert.equal(dataImg.symbols.get("buf"), 8);
  assert.equal(dataImg.symbols.get("str"), 16);
});

test("loadImage preserves disk, sets pc to RAM_BASE, and executes starter program", () => {
  const disk = seedDisk(64 * 1024);
  upsertFile(disk, "keep.txt", new TextEncoder().encode("persist-me"));
  const beforeDisk = disk.slice();

  const cpu = new Cpu({
    ramKB: 256,
    width: 320,
    height: 200,
    disk,
    firmware: getFirmware(),
  });
  cpu.run(10_000);

  // Reject invalid images without mutating hart
  const pcBefore = cpu.pc;
  assert.throws(() => cpu.loadImage({ bytes: new Uint8Array(0), symbols: new Map() }));
  assert.throws(() => cpu.loadImage({ bytes: new Uint8Array(3), symbols: new Map() }));
  assert.throws(() => cpu.loadImage({ bytes: new Uint8Array(256 * 1024 + 4), symbols: new Map() }));
  assert.equal(cpu.pc, pcBefore);

  // Load starter program
  const img = assemble(STARTER_SOURCE);
  cpu.loadImage(img);
  assert.equal(cpu.pc, RAM_BASE);
  assert.equal(cpu.reg[X.sp], ((RAM_BASE + cpu.ram.length) & ~15) >>> 0);
  assert.deepEqual(cpu.disk, beforeDisk);
  assert.equal(readConsole(cpu), "");

  // Run starter and assert background fill, gold bar pixel, and dark glyph pixel
  cpu.run(5000);
  // Background pixel at (0, 0) should be 0x101418
  assert.equal(cpu.fb[0], 0x10);
  assert.equal(cpu.fb[1], 0x14);
  assert.equal(cpu.fb[2], 0x18);
  assert.equal(cpu.fb[3], 255);
  // Gold bar pixel at (16, 16) should be 0xc4a36a
  const barOff = (16 * 320 + 16) * 4;
  assert.equal(cpu.fb[barOff], 0xc4);
  assert.equal(cpu.fb[barOff + 1], 0xa3);
  assert.equal(cpu.fb[barOff + 2], 0x6a);
  // Check that at least one glyph pixel in the "Lattice" region (x: 24..80, y: 20..28) is 0x101418
  let glyphDarkPixels = 0;
  for (let y = 20; y < 28; y++) {
    for (let x = 24; x < 80; x++) {
      const o = (y * 320 + x) * 4;
      if (cpu.fb[o] === 0x10 && cpu.fb[o + 1] === 0x14 && cpu.fb[o + 2] === 0x18) glyphDarkPixels++;
    }
  }
  assert.ok(glyphDarkPixels > 20, `expected drawn glyph pixels, got ${glyphDarkPixels}`);
  assert.deepEqual(cpu.disk, beforeDisk);
});

test("diskCommand write sets diskDirty and read does not", () => {
  const writeAndRead = tiny((a) => {
    a.li(X.t0, DEV.DISK_LBA);
    a.li(X.t1, 0);
    a.sw(X.t1, 0, X.t0); // LBA = 0
    a.li(X.t1, RAM_BASE + 1024);
    a.sw(X.t1, 4, X.t0); // ADDR
    a.li(X.t1, 2);
    a.sw(X.t1, 8, X.t0); // CMD = 2 (write)
    a.li(X.t2, DEV.HALT);
    a.sw(X.t1, 0, X.t2);
  }, 50);
  assert.equal(writeAndRead.diskStat, 0);
  assert.equal(writeAndRead.diskDirty, true);

  // Clear diskDirty and issue a read command (cmd = 1): must NOT set diskDirty
  writeAndRead.diskDirty = false;
  const readProg = assemble(`
    li t0, 0x10002000
    li t1, 0
    sw t1, 0(t0)
    li t1, 0x80000400
    sw t1, 4(t0)
    li t1, 1
    sw t1, 8(t0)
    li t2, 0x1000001c
    sw t1, 0(t2)
  `);
  writeAndRead.loadImage(readProg);
  writeAndRead.run(50);
  assert.equal(writeAndRead.diskStat, 0);
  assert.equal(writeAndRead.diskDirty, false);
});

test("mergeSnapIndex prefers IDB index, drops missing blobs, and reports orphans", () => {
  const s1: SnapMeta = { id: "s1", instanceId: "i1", name: "snap 1", t: 1 };
  const s2: SnapMeta = { id: "s2", instanceId: "i1", name: "snap 2", t: 2 };
  const s3: SnapMeta = { id: "s3", instanceId: "i1", name: "snap 3", t: 3 };

  // Prefer IDB over local when IDB is present, drop s3 (no blob), mark "orphan-x" as orphan
  const r1 = mergeSnapIndex([s1], [s1, s2, s3], new Set(["s1", "s2", "orphan-x"]));
  assert.deepEqual(r1.index.map((x) => x.id), ["s1", "s2"]);
  assert.deepEqual(r1.orphans, ["orphan-x"]);

  // Fall back to local when IDB index is null
  const r2 = mergeSnapIndex([s1, s3], null, new Set(["s1", "s2"]));
  assert.deepEqual(r2.index.map((x) => x.id), ["s1"]);
  assert.deepEqual(r2.orphans, ["s2"]);
});

let failed = 0;
for (const [name, fn] of tests) {
  try {
    fn();
    console.log("ok", name);
  } catch (error) {
    failed++;
    console.error("FAIL", name);
    console.error(error);
  }
}
if (failed > 0) process.exit(1);
