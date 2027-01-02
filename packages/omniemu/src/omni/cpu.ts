import { FONT8X8 } from "./font.ts";
import { DEV, RAM_BASE, sext } from "./layout.ts";

export type FirmwareImage = {
  bytes: Uint8Array;
  symbols: Map<string, number>;
};

export type CpuImage = {
  regs: number[];
  pc: number;
  ram: Uint8Array;
  fb: Uint8Array;
  disk: Uint8Array;
  kbd: number[];
  mouseX: number;
  mouseY: number;
  mouseBtn: number;
  cycles: number;
  halted: boolean;
  trap: string | null;
  elapsed: number;
  width: number;
  height: number;
  blitX?: number;
  blitY?: number;
  blitW?: number;
  blitH?: number;
  blitColor?: number;
  diskLba?: number;
  diskAddr?: number;
  diskStat?: number;
};

/**
 * RV32I plus the M multiply/divide group (MUL, MULH, MULHSU, MULHU, DIV, DIVU, REM, REMU).
 * No MMU, no CSRs, no interrupts, no compressed ISA. ECALL and illegal opcodes trap.
 */
export class Cpu {
  readonly ram: Uint8Array;
  fb: Uint8ClampedArray;
  disk: Uint8Array;
  readonly width: number;
  readonly height: number;
  symbols: Map<string, number>;
  readonly reg = new Uint32Array(32);
  pc = RAM_BASE;
  cycles = 0;
  halted = false;
  trap: string | null = null;
  kbd: number[] = [];
  mouseX: number;
  mouseY: number;
  mouseBtn = 0;
  private elapsed = 0;
  private clockOn = false;
  private clockStart = 0;
  private blitX = 0;
  private blitY = 0;
  private blitW = 0;
  private blitH = 0;
  private blitColor = 0;
  private diskLba = 0;
  private diskAddr = 0;
  diskStat = 0;
  /** Set when a pixel changes. The presenter clears it after copying the frame. */
  fbDirty = true;
  /** Set when a guest disk sector write succeeds. Lab clears it when persisting. */
  diskDirty = false;

  constructor(opts: {
    ramKB: number;
    width: number;
    height: number;
    disk: Uint8Array;
    firmware: FirmwareImage;
  }) {
    if (opts.ramKB * 1024 < opts.firmware.bytes.length) {
      throw new Error("Firmware does not fit in machine memory");
    }
    this.ram = new Uint8Array(opts.ramKB * 1024);
    this.width = opts.width;
    this.height = opts.height;
    this.fb = new Uint8ClampedArray(opts.width * opts.height * 4);
    this.disk = opts.disk;
    this.symbols = opts.firmware.symbols;
    this.mouseX = Math.floor(opts.width / 2);
    this.mouseY = Math.floor(opts.height / 2);
    this.ram.set(opts.firmware.bytes);
    for (let i = 3; i < this.fb.length; i += 4) this.fb[i] = 255;
  }

  sym(name: string): number {
    const addr = this.symbols.get(name);
    if (addr === undefined) throw new Error(`missing symbol ${name}`);
    return addr;
  }

  loadImage(image: { bytes: Uint8Array; symbols: Map<string, number> }): void {
    const len = image.bytes.length;
    if (len === 0) throw new Error("Image is empty");
    if (len > this.ram.length) {
      throw new Error(`Image is ${len} bytes, which exceeds ${this.ram.length} bytes of RAM`);
    }
    if (len % 4 !== 0) throw new Error(`Image size ${len} is not a multiple of 4`);
    this.ram.fill(0);
    this.ram.set(image.bytes, 0);
    this.symbols = new Map(image.symbols);
    this.reg.fill(0);
    this.reg[2] = ((RAM_BASE + this.ram.length) & ~15) >>> 0;
    this.pc = RAM_BASE;
    this.halted = false;
    this.trap = null;
    this.kbd = [];
    this.fb.fill(0);
    for (let i = 3; i < this.fb.length; i += 4) this.fb[i] = 255;
    this.fbDirty = true;
    this.cycles = 0;
  }

  setClock(active: boolean): void {
    const now = nowMs();
    if (this.clockOn && !active) {
      this.elapsed += now - this.clockStart;
      this.clockOn = false;
    } else if (!this.clockOn && active) {
      this.clockStart = now;
      this.clockOn = true;
    }
  }

  timeMs(): number {
    const live = this.clockOn ? nowMs() - this.clockStart : 0;
    return Math.floor(this.elapsed + live);
  }

  pushKey(code: number): boolean {
    if (this.kbd.length >= 64) return false;
    this.kbd.push(code & 0xff);
    return true;
  }

  pushText(text: string): void {
    const norm = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    for (const ch of norm) {
      if (ch === "\n") this.pushKey(13);
      else if (ch.charCodeAt(0) <= 255) this.pushKey(ch.charCodeAt(0));
    }
  }

  setPointer(x: number, y: number, buttons: number): void {
    this.mouseX = Math.max(0, Math.min(this.width - 1, x | 0));
    this.mouseY = Math.max(0, Math.min(this.height - 1, y | 0));
    this.mouseBtn = buttons & 7;
  }

  run(budget: number): number {
    let n = 0;
    while (n < budget && !this.halted) {
      this.step();
      n++;
    }
    this.cycles += n;
    return n;
  }

  capture(): CpuImage {
    return {
      regs: Array.from(this.reg),
      pc: this.pc,
      ram: this.ram.slice(),
      fb: new Uint8Array(this.fb),
      disk: this.disk.slice(),
      kbd: this.kbd.slice(),
      mouseX: this.mouseX,
      mouseY: this.mouseY,
      mouseBtn: this.mouseBtn,
      cycles: this.cycles,
      halted: this.halted,
      trap: this.trap,
      elapsed: this.timeMs(),
      width: this.width,
      height: this.height,
      blitX: this.blitX,
      blitY: this.blitY,
      blitW: this.blitW,
      blitH: this.blitH,
      blitColor: this.blitColor,
      diskLba: this.diskLba,
      diskAddr: this.diskAddr,
      diskStat: this.diskStat,
    };
  }

  restore(image: CpuImage): void {
    if (image.ram.length !== this.ram.length) {
      throw new Error("Snapshot memory size does not match this machine");
    }
    if (image.width !== this.width || image.height !== this.height || image.fb.length !== this.fb.length) {
      throw new Error("Snapshot display size does not match this machine");
    }
    this.reg.set(image.regs);
    this.pc = image.pc >>> 0;
    this.ram.set(image.ram);
    this.fb.set(image.fb);
    this.disk = image.disk.slice();
    this.kbd = image.kbd.slice();
    this.mouseX = image.mouseX;
    this.mouseY = image.mouseY;
    this.mouseBtn = image.mouseBtn;
    this.cycles = image.cycles;
    this.halted = image.halted;
    this.trap = image.trap;
    this.elapsed = image.elapsed;
    this.clockOn = false;
    this.blitX = image.blitX ?? 0;
    this.blitY = image.blitY ?? 0;
    this.blitW = image.blitW ?? 0;
    this.blitH = image.blitH ?? 0;
    this.blitColor = image.blitColor ?? 0;
    this.diskLba = image.diskLba ?? 0;
    this.diskAddr = image.diskAddr ?? 0;
    this.diskStat = image.diskStat ?? 0;
    this.fbDirty = true;
  }

  readU8(addr: number): number {
    const off = addr - RAM_BASE;
    if (off >= 0 && off < this.ram.length) return this.ram[off] ?? 0;
    return this.mmioRead(addr) & 0xff;
  }

  readU32(addr: number): number {
    return (
      this.readU8(addr) |
      (this.readU8(addr + 1) << 8) |
      (this.readU8(addr + 2) << 16) |
      (this.readU8(addr + 3) << 24)
    ) >>> 0;
  }

  private step(): void {
    const pc = this.pc >>> 0;
    if ((pc & 3) !== 0 || pc < RAM_BASE || pc + 4 > RAM_BASE + this.ram.length) {
      this.fault(`fetch outside memory at ${hex(pc)}`);
      return;
    }
    const inst = this.loadU32Ram(pc - RAM_BASE);
    this.pc = (pc + 4) >>> 0;
    if ((inst & 3) !== 3) {
      this.fault(`compressed instruction ${hex(inst)} at ${hex(pc)}`);
      return;
    }
    const opcode = inst & 0x7f;
    const rd = (inst >> 7) & 31;
    const funct3 = (inst >> 12) & 7;
    const rs1 = (inst >> 15) & 31;
    const rs2 = (inst >> 20) & 31;
    const funct7 = (inst >> 25) & 0x7f;
    const immI = sext(inst >>> 20, 12);
    const immS = sext(((inst >>> 25) << 5) | ((inst >> 7) & 0x1f), 12);
    const immB = sext(
      ((inst >>> 31) << 12) | (((inst >> 7) & 1) << 11) | (((inst >> 25) & 0x3f) << 5) | (((inst >> 8) & 0xf) << 1),
      13,
    );
    const immJ = sext(
      ((inst >>> 31) << 20) |
        (((inst >> 12) & 0xff) << 12) |
        (((inst >> 20) & 1) << 11) |
        (((inst >> 21) & 0x3ff) << 1),
      21,
    );
    const immU = inst & 0xfffff000;

    switch (opcode) {
      case 0x37:
        this.setReg(rd, immU);
        return;
      case 0x17:
        this.setReg(rd, (pc + immU) >>> 0);
        return;
      case 0x6f:
        this.setReg(rd, this.pc);
        this.pc = (pc + immJ) >>> 0;
        return;
      case 0x67: {
        const target = (this.reg[rs1]! + immI) & ~1;
        this.setReg(rd, this.pc);
        this.pc = target >>> 0;
        return;
      }
      case 0x63: {
        const a = this.reg[rs1]!;
        const b = this.reg[rs2]!;
        const sa = a | 0;
        const sb = b | 0;
        let take = false;
        if (funct3 === 0) take = a === b;
        else if (funct3 === 1) take = a !== b;
        else if (funct3 === 4) take = sa < sb;
        else if (funct3 === 5) take = sa >= sb;
        else if (funct3 === 6) take = a < b;
        else if (funct3 === 7) take = a >= b;
        else {
          this.fault(`bad branch ${hex(inst)} at ${hex(pc)}`);
          return;
        }
        if (take) this.pc = (pc + immB) >>> 0;
        return;
      }
      case 0x03: {
        const addr = (this.reg[rs1]! + immI) >>> 0;
        this.setReg(rd, this.load(addr, funct3));
        return;
      }
      case 0x23: {
        const addr = (this.reg[rs1]! + immS) >>> 0;
        this.store(addr, funct3, this.reg[rs2]!);
        return;
      }
      case 0x13: {
        const a = this.reg[rs1]!;
        const shamt = immI & 31;
        const top = (immI >> 5) & 0x7f;
        if (funct3 === 0) this.setReg(rd, (a + immI) >>> 0);
        else if (funct3 === 2) this.setReg(rd, (a | 0) < immI ? 1 : 0);
        else if (funct3 === 3) this.setReg(rd, a < (immI >>> 0) ? 1 : 0);
        else if (funct3 === 4) this.setReg(rd, a ^ (immI >>> 0));
        else if (funct3 === 6) this.setReg(rd, a | (immI >>> 0));
        else if (funct3 === 7) this.setReg(rd, a & (immI >>> 0));
        else if (funct3 === 1) {
          if (top !== 0) this.fault(`bad slli ${hex(inst)} at ${hex(pc)}`);
          else this.setReg(rd, a << shamt);
        } else if (funct3 === 5) {
          if (top === 0) this.setReg(rd, a >>> shamt);
          else if (top === 0x20) this.setReg(rd, (a | 0) >> shamt);
          else this.fault(`bad shift ${hex(inst)} at ${hex(pc)}`);
        } else this.fault(`bad op-imm ${hex(inst)} at ${hex(pc)}`);
        return;
      }
      case 0x33: {
        const a = this.reg[rs1]!;
        const b = this.reg[rs2]!;
        const sa = a | 0;
        const sb = b | 0;
        if (funct7 === 1) {
          if (funct3 === 0) this.setReg(rd, Math.imul(sa, sb));
          else if (funct3 === 1) this.setReg(rd, mulhi(a, b, "ss"));
          else if (funct3 === 2) this.setReg(rd, mulhi(a, b, "su"));
          else if (funct3 === 3) this.setReg(rd, mulhi(a, b, "uu"));
          else if (funct3 === 4) {
            if (sb === 0) this.setReg(rd, 0xffffffff);
            else if (sa === -2147483648 && sb === -1) this.setReg(rd, a);
            else this.setReg(rd, (sa / sb) | 0);
          } else if (funct3 === 5) this.setReg(rd, b === 0 ? 0xffffffff : Math.floor(a / b));
          else if (funct3 === 6) {
            if (sb === 0) this.setReg(rd, a);
            else if (sa === -2147483648 && sb === -1) this.setReg(rd, 0);
            else this.setReg(rd, sa % sb);
          } else if (funct3 === 7) this.setReg(rd, b === 0 ? a : a % b);
          else this.fault(`bad mul/div ${hex(inst)} at ${hex(pc)}`);
          return;
        }
        const sh = b & 31;
        if (funct7 === 0 && funct3 === 0) this.setReg(rd, (a + b) >>> 0);
        else if (funct7 === 0x20 && funct3 === 0) this.setReg(rd, (a - b) >>> 0);
        else if (funct7 === 0 && funct3 === 1) this.setReg(rd, a << sh);
        else if (funct7 === 0 && funct3 === 2) this.setReg(rd, sa < sb ? 1 : 0);
        else if (funct7 === 0 && funct3 === 3) this.setReg(rd, a < b ? 1 : 0);
        else if (funct7 === 0 && funct3 === 4) this.setReg(rd, a ^ b);
        else if (funct7 === 0 && funct3 === 5) this.setReg(rd, a >>> sh);
        else if (funct7 === 0x20 && funct3 === 5) this.setReg(rd, sa >> sh);
        else if (funct7 === 0 && funct3 === 6) this.setReg(rd, a | b);
        else if (funct7 === 0 && funct3 === 7) this.setReg(rd, a & b);
        else this.fault(`bad op ${hex(inst)} at ${hex(pc)}`);
        return;
      }
      case 0x0f:
        return;
      case 0x73:
        this.fault(inst === 0x73 ? `ecall at ${hex(pc)}` : `system ${hex(inst)} at ${hex(pc)}`);
        return;
      default:
        this.fault(`illegal instruction ${hex(inst)} at ${hex(pc)}`);
    }
  }

  private load(addr: number, funct3: number): number {
    const size = funct3 === 0 || funct3 === 4 ? 1 : funct3 === 1 || funct3 === 5 ? 2 : funct3 === 2 ? 4 : 0;
    if (size === 0) {
      this.fault(`bad load funct3 ${funct3}`);
      return 0;
    }
    const off = addr - RAM_BASE;
    if (off >= 0 && off + size <= this.ram.length) {
      let val = 0;
      for (let i = 0; i < size; i++) val |= (this.ram[off + i] ?? 0) << (8 * i);
      if (funct3 === 0) return sext(val, 8);
      if (funct3 === 1) return sext(val, 16);
      return val >>> 0;
    }
    if (size === 4) return this.mmioRead(addr) >>> 0;
    return 0;
  }

  private store(addr: number, funct3: number, value: number): void {
    const size = funct3 === 0 ? 1 : funct3 === 1 ? 2 : funct3 === 2 ? 4 : 0;
    if (size === 0) {
      this.fault(`bad store funct3 ${funct3}`);
      return;
    }
    const off = addr - RAM_BASE;
    if (off >= 0 && off + size <= this.ram.length) {
      for (let i = 0; i < size; i++) this.ram[off + i] = (value >>> (8 * i)) & 0xff;
      return;
    }
    if (size === 4) this.mmioWrite(addr, value >>> 0);
  }

  private loadU32Ram(off: number): number {
    return (
      (this.ram[off]! |
        (this.ram[off + 1]! << 8) |
        (this.ram[off + 2]! << 16) |
        (this.ram[off + 3]! << 24)) >>>
      0
    );
  }

  private mmioRead(addr: number): number {
    switch (addr) {
      case DEV.KBD_DATA:
        return this.kbd.shift() ?? 0;
      case DEV.MOUSE_X:
        return this.mouseX >>> 0;
      case DEV.MOUSE_Y:
        return this.mouseY >>> 0;
      case DEV.MOUSE_BTN:
        return this.mouseBtn >>> 0;
      case DEV.TIME_MS:
        return this.timeMs() >>> 0;
      case DEV.DISP_W:
        return this.width >>> 0;
      case DEV.DISP_H:
        return this.height >>> 0;
      case DEV.RAM_SIZE:
        return this.ram.length >>> 0;
      case DEV.BLIT_X:
        return this.blitX >>> 0;
      case DEV.BLIT_Y:
        return this.blitY >>> 0;
      case DEV.BLIT_W:
        return this.blitW >>> 0;
      case DEV.BLIT_H:
        return this.blitH >>> 0;
      case DEV.BLIT_COLOR:
        return this.blitColor >>> 0;
      case DEV.DISK_STAT:
        return this.diskStat >>> 0;
      case DEV.DISK_COUNT:
        return (this.disk.length / 512) >>> 0;
      default:
        return 0;
    }
  }

  private mmioWrite(addr: number, value: number): void {
    switch (addr) {
      case DEV.HALT:
        this.halted = true;
        return;
      case DEV.BLIT_X:
        this.blitX = value >>> 0;
        return;
      case DEV.BLIT_Y:
        this.blitY = value >>> 0;
        return;
      case DEV.BLIT_W:
        this.blitW = value >>> 0;
        return;
      case DEV.BLIT_H:
        this.blitH = value >>> 0;
        return;
      case DEV.BLIT_COLOR:
        this.blitColor = value >>> 0;
        return;
      case DEV.BLIT_OP:
        if ((value & 0xff) === 1) this.fillRect();
        return;
      case DEV.BLIT_CH:
        this.drawGlyph(value & 0xff);
        return;
      case DEV.DISK_LBA:
        this.diskLba = value >>> 0;
        return;
      case DEV.DISK_ADDR:
        this.diskAddr = value >>> 0;
        return;
      case DEV.DISK_CMD:
        this.diskCommand(value & 0xff);
        return;
      default:
        return;
    }
  }

  private fillRect(): void {
    const w = Math.min(this.blitW, this.width);
    const h = Math.min(this.blitH, this.height);
    for (let y = 0; y < h; y++) {
      const py = this.blitY + y;
      if (py >= this.height) break;
      for (let x = 0; x < w; x++) {
        const px = this.blitX + x;
        if (px >= this.width) break;
        this.setPixel(px, py, this.blitColor);
      }
    }
  }

  private drawGlyph(ch: number): void {
    const glyph = ch < 128 ? ch : 63;
    const base = glyph * 8;
    for (let row = 0; row < 8; row++) {
      const bits = FONT8X8[base + row] ?? 0;
      const py = this.blitY + row;
      if (py >= this.height) break;
      for (let col = 0; col < 8; col++) {
        if ((bits & (1 << col)) === 0) continue;
        const px = this.blitX + col;
        if (px >= this.width) break;
        this.setPixel(px, py, this.blitColor);
      }
    }
  }

  private setPixel(x: number, y: number, color: number): void {
    const o = (y * this.width + x) * 4;
    this.fb[o] = (color >> 16) & 0xff;
    this.fb[o + 1] = (color >> 8) & 0xff;
    this.fb[o + 2] = color & 0xff;
    this.fb[o + 3] = 255;
    this.fbDirty = true;
  }

  private diskCommand(cmd: number): void {
    const byteOff = this.diskLba * 512;
    const ramOff = this.diskAddr - RAM_BASE;
    if (byteOff < 0 || byteOff + 512 > this.disk.length || ramOff < 0 || ramOff + 512 > this.ram.length) {
      this.diskStat = 1;
      return;
    }
    if (cmd === 1) {
      this.ram.set(this.disk.subarray(byteOff, byteOff + 512), ramOff);
      this.diskStat = 0;
      return;
    }
    if (cmd === 2) {
      this.disk.set(this.ram.subarray(ramOff, ramOff + 512), byteOff);
      this.diskStat = 0;
      this.diskDirty = true;
      return;
    }
    this.diskStat = 1;
  }

  private setReg(rd: number, value: number): void {
    if (rd !== 0) this.reg[rd] = value >>> 0;
  }

  private fault(message: string): void {
    this.trap = message;
    this.halted = true;
  }
}

function mulhi(a: number, b: number, kind: "ss" | "su" | "uu"): number {
  const rs1 = kind === "uu" ? BigInt(a >>> 0) : BigInt(a | 0);
  const rs2 = kind === "ss" ? BigInt(b | 0) : BigInt(b >>> 0);
  return Number(BigInt.asUintN(32, (rs1 * rs2) >> 32n));
}

function nowMs(): number {
  return globalThis.performance?.now?.() ?? Date.now();
}

export function imageProblem(
  image: CpuImage,
  spec: { ramBytes: number; width: number; height: number; diskBytes: number },
): string | null {
  if (!Array.isArray(image.regs) || image.regs.length !== 32) return "Snapshot registers are incomplete.";
  if (!(image.ram instanceof Uint8Array) || image.ram.length !== spec.ramBytes) {
    return "Snapshot memory does not match this machine.";
  }
  if (image.width !== spec.width || image.height !== spec.height) {
    return `Snapshot display is ${image.width}×${image.height}. This machine is ${spec.width}×${spec.height}.`;
  }
  if (!(image.fb instanceof Uint8Array) || image.fb.length !== spec.width * spec.height * 4) {
    return "Snapshot display buffer does not match this machine.";
  }
  if (!(image.disk instanceof Uint8Array) || image.disk.length !== spec.diskBytes) {
    return "Snapshot disk does not match this machine.";
  }
  return null;
}

function hex(n: number): string {
  return `0x${(n >>> 0).toString(16).padStart(8, "0")}`;
}
