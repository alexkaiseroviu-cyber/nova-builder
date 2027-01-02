import { splitImm } from "./layout.ts";

type Fixup =
  | { at: number; label: string; kind: "b" }
  | { at: number; label: string; kind: "j" }
  | { at: number; label: string; kind: "la"; rd: number };

/**
 * RV32I + M assembler. Labels are byte offsets from the start of the image.
 * Branch fixups throw if a target is outside the 12-bit B-immediate.
 */
export class Asm {
  private words: number[] = [];
  readonly labels = new Map<string, number>();
  private fixups: Fixup[] = [];

  here(): number {
    return this.words.length * 4;
  }

  label(name: string): void {
    if (this.labels.has(name)) throw new Error(`duplicate label ${name}`);
    this.labels.set(name, this.here());
  }

  private emit(word: number): void {
    this.words.push(word >>> 0);
  }

  word(value: number): void {
    this.emit(value);
  }

  private r(funct7: number, rs2: number, rs1: number, funct3: number, rd: number, opcode: number): void {
    this.emit((funct7 << 25) | (rs2 << 20) | (rs1 << 15) | (funct3 << 12) | (rd << 7) | opcode);
  }

  private i(imm: number, rs1: number, funct3: number, rd: number, opcode: number): void {
    this.emit(((imm & 0xfff) << 20) | (rs1 << 15) | (funct3 << 12) | (rd << 7) | opcode);
  }

  private s(imm: number, rs2: number, rs1: number, funct3: number, opcode: number): void {
    const v = imm & 0xfff;
    this.emit(((v >> 5) << 25) | (rs2 << 20) | (rs1 << 15) | (funct3 << 12) | ((v & 0x1f) << 7) | opcode);
  }

  add(rd: number, rs1: number, rs2: number): void {
    this.r(0, rs2, rs1, 0, rd, 0x33);
  }
  sub(rd: number, rs1: number, rs2: number): void {
    this.r(0x20, rs2, rs1, 0, rd, 0x33);
  }
  and(rd: number, rs1: number, rs2: number): void {
    this.r(0, rs2, rs1, 7, rd, 0x33);
  }
  or(rd: number, rs1: number, rs2: number): void {
    this.r(0, rs2, rs1, 6, rd, 0x33);
  }
  xor(rd: number, rs1: number, rs2: number): void {
    this.r(0, rs2, rs1, 4, rd, 0x33);
  }
  sll(rd: number, rs1: number, rs2: number): void {
    this.r(0, rs2, rs1, 1, rd, 0x33);
  }
  srl(rd: number, rs1: number, rs2: number): void {
    this.r(0, rs2, rs1, 5, rd, 0x33);
  }
  sra(rd: number, rs1: number, rs2: number): void {
    this.r(0x20, rs2, rs1, 5, rd, 0x33);
  }
  slt(rd: number, rs1: number, rs2: number): void {
    this.r(0, rs2, rs1, 2, rd, 0x33);
  }
  sltu(rd: number, rs1: number, rs2: number): void {
    this.r(0, rs2, rs1, 3, rd, 0x33);
  }
  mul(rd: number, rs1: number, rs2: number): void {
    this.r(0x01, rs2, rs1, 0, rd, 0x33);
  }
  mulh(rd: number, rs1: number, rs2: number): void {
    this.r(0x01, rs2, rs1, 1, rd, 0x33);
  }
  mulhsu(rd: number, rs1: number, rs2: number): void {
    this.r(0x01, rs2, rs1, 2, rd, 0x33);
  }
  mulhu(rd: number, rs1: number, rs2: number): void {
    this.r(0x01, rs2, rs1, 3, rd, 0x33);
  }
  div(rd: number, rs1: number, rs2: number): void {
    this.r(0x01, rs2, rs1, 4, rd, 0x33);
  }
  divu(rd: number, rs1: number, rs2: number): void {
    this.r(0x01, rs2, rs1, 5, rd, 0x33);
  }
  rem(rd: number, rs1: number, rs2: number): void {
    this.r(0x01, rs2, rs1, 6, rd, 0x33);
  }
  remu(rd: number, rs1: number, rs2: number): void {
    this.r(0x01, rs2, rs1, 7, rd, 0x33);
  }

  addi(rd: number, rs1: number, imm: number): void {
    this.i(imm, rs1, 0, rd, 0x13);
  }
  andi(rd: number, rs1: number, imm: number): void {
    this.i(imm, rs1, 7, rd, 0x13);
  }
  ori(rd: number, rs1: number, imm: number): void {
    this.i(imm, rs1, 6, rd, 0x13);
  }
  xori(rd: number, rs1: number, imm: number): void {
    this.i(imm, rs1, 4, rd, 0x13);
  }
  slli(rd: number, rs1: number, shamt: number): void {
    this.i(shamt & 31, rs1, 1, rd, 0x13);
  }
  srli(rd: number, rs1: number, shamt: number): void {
    this.i(shamt & 31, rs1, 5, rd, 0x13);
  }
  srai(rd: number, rs1: number, shamt: number): void {
    this.i(0x400 | (shamt & 31), rs1, 5, rd, 0x13);
  }

  lui(rd: number, imm20: number): void {
    this.emit(((imm20 & 0xfffff) << 12) | (rd << 7) | 0x37);
  }
  auipc(rd: number, imm20: number): void {
    this.emit(((imm20 & 0xfffff) << 12) | (rd << 7) | 0x17);
  }

  lb(rd: number, off: number, rs1: number): void {
    this.i(off, rs1, 0, rd, 0x03);
  }
  lh(rd: number, off: number, rs1: number): void {
    this.i(off, rs1, 1, rd, 0x03);
  }
  lw(rd: number, off: number, rs1: number): void {
    this.i(off, rs1, 2, rd, 0x03);
  }
  lbu(rd: number, off: number, rs1: number): void {
    this.i(off, rs1, 4, rd, 0x03);
  }
  lhu(rd: number, off: number, rs1: number): void {
    this.i(off, rs1, 5, rd, 0x03);
  }

  sb(rs2: number, off: number, rs1: number): void {
    this.s(off, rs2, rs1, 0, 0x23);
  }
  sh(rs2: number, off: number, rs1: number): void {
    this.s(off, rs2, rs1, 1, 0x23);
  }
  sw(rs2: number, off: number, rs1: number): void {
    this.s(off, rs2, rs1, 2, 0x23);
  }

  private b(rs1: number, rs2: number, label: string, funct3: number): void {
    const at = this.here();
    this.emit((rs2 << 20) | (rs1 << 15) | (funct3 << 12) | 0x63);
    this.fixups.push({ at, label, kind: "b" });
  }
  beq(rs1: number, rs2: number, label: string): void {
    this.b(rs1, rs2, label, 0);
  }
  bne(rs1: number, rs2: number, label: string): void {
    this.b(rs1, rs2, label, 1);
  }
  blt(rs1: number, rs2: number, label: string): void {
    this.b(rs1, rs2, label, 4);
  }
  bge(rs1: number, rs2: number, label: string): void {
    this.b(rs1, rs2, label, 5);
  }
  bltu(rs1: number, rs2: number, label: string): void {
    this.b(rs1, rs2, label, 6);
  }
  bgeu(rs1: number, rs2: number, label: string): void {
    this.b(rs1, rs2, label, 7);
  }

  jal(rd: number, label: string): void {
    const at = this.here();
    this.emit((rd << 7) | 0x6f);
    this.fixups.push({ at, label, kind: "j" });
  }
  j(label: string): void {
    this.jal(0, label);
  }
  call(label: string): void {
    this.jal(1, label);
  }
  jalr(rd: number, rs1: number, imm: number): void {
    this.i(imm, rs1, 0, rd, 0x67);
  }
  ret(): void {
    this.jalr(0, 1, 0);
  }

  /** rd = rs (addi rd, rs, 0). */
  mv(rd: number, rs: number): void {
    this.addi(rd, rs, 0);
  }

  li(rd: number, imm: number): void {
    const { hi, lo } = splitImm(imm);
    if (hi === 0) {
      this.addi(rd, 0, lo);
      return;
    }
    this.lui(rd, hi);
    if (lo !== 0) this.addi(rd, rd, lo);
  }

  /** rd = absolute address of label, via AUIPC/ADDI relative to this point. */
  la(rd: number, label: string): void {
    const at = this.here();
    this.auipc(rd, 0);
    this.addi(rd, rd, 0);
    this.fixups.push({ at, label, kind: "la", rd });
  }

  ascii(name: string, text: string): void {
    this.label(name);
    const bytes = Array.from(text, (ch) => ch.charCodeAt(0) & 0xff);
    bytes.push(0);
    while (bytes.length % 4 !== 0) bytes.push(0);
    for (let i = 0; i < bytes.length; i += 4) {
      this.emit(bytes[i]! | (bytes[i + 1]! << 8) | (bytes[i + 2]! << 16) | (bytes[i + 3]! << 24));
    }
  }

  space(name: string, bytes: number): void {
    this.label(name);
    const words = Math.ceil(bytes / 4);
    for (let i = 0; i < words; i++) this.emit(0);
  }

  finish(): Uint8Array {
    for (const fix of this.fixups) {
      const target = this.labels.get(fix.label);
      if (target === undefined) throw new Error(`undefined label ${fix.label}`);
      const index = fix.at / 4;
      if (fix.kind === "la") {
        const delta = target - fix.at;
        const { hi, lo } = splitImm(delta);
        this.words[index] = (((hi & 0xfffff) << 12) | (fix.rd << 7) | 0x17) >>> 0;
        this.words[index + 1] =
          (((lo & 0xfff) << 20) | (fix.rd << 15) | (fix.rd << 7) | 0x13) >>> 0;
        continue;
      }
      const off = target - fix.at;
      if (off % 2 !== 0) throw new Error(`odd branch to ${fix.label}`);
      if (fix.kind === "b") {
        if (off < -4096 || off >= 4096) {
          throw new Error(`branch to ${fix.label} is ${off} bytes from ${fix.at}`);
        }
        const bit12 = (off >> 12) & 1;
        const bit11 = (off >> 11) & 1;
        const bit10_5 = (off >> 5) & 0x3f;
        const bit4_1 = (off >> 1) & 0xf;
        this.words[index] =
          (this.words[index]! |
            (bit12 << 31) |
            (bit10_5 << 25) |
            (bit4_1 << 8) |
            (bit11 << 7)) >>>
          0;
      } else {
        if (off < -1048576 || off >= 1048576) {
          throw new Error(`jump to ${fix.label} is ${off} bytes from ${fix.at}`);
        }
        const bit20 = (off >> 20) & 1;
        const bit10_1 = (off >> 1) & 0x3ff;
        const bit11 = (off >> 11) & 1;
        const bit19_12 = (off >> 12) & 0xff;
        this.words[index] =
          (this.words[index]! |
            (bit20 << 31) |
            (bit10_1 << 21) |
            (bit11 << 20) |
            (bit19_12 << 12)) >>>
          0;
      }
    }
    const out = new Uint8Array(this.words.length * 4);
    const view = new DataView(out.buffer);
    this.words.forEach((word, i) => view.setUint32(i * 4, word, true));
    return out;
  }
}

export function frameSize(saved: number): number {
  if (saved <= 0) return 0;
  return Math.ceil((saved * 4) / 16) * 16;
}
