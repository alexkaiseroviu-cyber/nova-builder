import { Asm } from "./asm.ts";
import { X } from "./layout.ts";

export const STARTER_SOURCE = `# Lattice guest. Reset returns to Cinder.
# Blitter: store X Y W H COLOR, then store 1 to OP.
# Store a byte to CH to draw an 8x8 glyph at X,Y.

li t0, 0x10001000
li t1, 0
sw t1, 0(t0)       # X
sw t1, 4(t0)       # Y
li t1, 320
sw t1, 8(t0)       # W — use DISP_W if you read it instead
li t1, 200
sw t1, 12(t0)      # H
li t1, 0x101418
sw t1, 16(t0)      # COLOR
li t1, 1
sw t1, 20(t0)      # OP fill

li t1, 16
sw t1, 0(t0)
sw t1, 4(t0)
li t1, 96
sw t1, 8(t0)
li t1, 24
sw t1, 12(t0)
li t1, 0xc4a36a
sw t1, 16(t0)
li t1, 1
sw t1, 20(t0)

li t1, 24
sw t1, 0(t0)
li t1, 20
sw t1, 4(t0)
li t1, 0x101418
sw t1, 16(t0)
la a0, msg
draw:
  lbu t1, 0(a0)
  beq t1, zero, spin
  sw t1, 24(t0)    # CH — t0 still holds the blitter base
  addi a0, a0, 1
  lw t1, 0(t0)
  addi t1, t1, 8
  sw t1, 0(t0)
  j draw
spin:
  j spin

.ascii msg, "Lattice"
`;

const LABEL_RE = /^[A-Za-z_.][A-Za-z0-9_.]*$/;
const IMM_RE = /^(-?)(?:0[xX]([0-9a-fA-F]+)|(\d+))$/;

const R_OPS = new Set([
  "add", "sub", "and", "or", "xor", "sll", "srl", "sra", "slt", "sltu",
  "mul", "mulh", "mulhsu", "mulhu", "div", "divu", "rem", "remu",
] as const);

const I_ARITH_OPS = new Set(["addi", "andi", "ori", "xori"] as const);
const I_SHIFT_OPS = new Set(["slli", "srli", "srai"] as const);
const LOAD_OPS = new Set(["lb", "lh", "lw", "lbu", "lhu"] as const);
const STORE_OPS = new Set(["sb", "sh", "sw"] as const);
const BRANCH_OPS = new Set(["beq", "bne", "blt", "bge", "bltu", "bgeu"] as const);

function stripComment(line: string): string {
  let inQuote = false;
  let escape = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQuote) {
      if (escape) {
        escape = false;
      } else if (ch === "\\") {
        escape = true;
      } else if (ch === '"') {
        inQuote = false;
      }
      continue;
    }
    if (ch === '"') {
      inQuote = true;
    } else if (ch === "#") {
      return line.slice(0, i);
    }
  }
  return line;
}

function splitOperands(rest: string, lineNo: number): string[] {
  const trimmed = rest.trim();
  if (!trimmed) return [];
  const parts: string[] = [];
  let cur = "";
  let inQuote = false;
  let escape = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (inQuote) {
      cur += ch;
      if (escape) {
        escape = false;
      } else if (ch === "\\") {
        escape = true;
      } else if (ch === '"') {
        inQuote = false;
      }
      continue;
    }
    if (ch === '"') {
      inQuote = true;
      cur += ch;
    } else if (ch === ",") {
      const piece = cur.trim();
      if (!piece) throw new Error(`line ${lineNo}: empty operand`);
      parts.push(piece);
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (inQuote) throw new Error(`line ${lineNo}: unterminated string`);
  const last = cur.trim();
  if (!last) throw new Error(`line ${lineNo}: trailing comma`);
  parts.push(last);
  return parts;
}

function expectArity(op: string, args: string[], expected: number, lineNo: number): void {
  if (args.length !== expected) {
    throw new Error(`line ${lineNo}: ${op} expects ${expected} operand(s), got ${args.length}`);
  }
}

function parseReg(token: string, lineNo: number): number {
  if (Object.prototype.hasOwnProperty.call(X, token)) {
    return X[token as keyof typeof X];
  }
  const m = /^x(\d+)$/.exec(token);
  if (m) {
    const n = Number(m[1]);
    if (n >= 0 && n <= 31) return n;
  }
  throw new Error(`line ${lineNo}: unknown register "${token}"`);
}

function parseImm(token: string, min: number, max: number, lineNo: number): number {
  const m = IMM_RE.exec(token);
  if (!m) throw new Error(`line ${lineNo}: invalid immediate "${token}"`);
  const neg = m[1] === "-";
  const mag = m[2] !== undefined ? Number.parseInt(m[2], 16) : Number.parseInt(m[3]!, 10);
  if (!Number.isSafeInteger(mag)) throw new Error(`line ${lineNo}: immediate "${token}" out of range`);
  const val = neg ? -mag : mag;
  if (val < min || val > max) {
    throw new Error(`line ${lineNo}: immediate ${token} out of range [${min}, ${max}]`);
  }
  return val;
}

function parseLabel(token: string, lineNo: number): string {
  if (!LABEL_RE.test(token)) {
    throw new Error(`line ${lineNo}: invalid label "${token}"`);
  }
  return token;
}

function parseMem(token: string, lineNo: number): { off: number; rs1: number } {
  const m = /^([^\s()]+)\s*\(\s*([^\s()]+)\s*\)$/.exec(token);
  if (!m) throw new Error(`line ${lineNo}: expected imm(reg), got "${token}"`);
  return {
    off: parseImm(m[1]!, -2048, 2047, lineNo),
    rs1: parseReg(m[2]!, lineNo),
  };
}

function parseQuotedString(token: string, lineNo: number): string {
  if (token.length < 2 || token[0] !== '"' || token[token.length - 1] !== '"') {
    throw new Error(`line ${lineNo}: expected quoted string`);
  }
  let out = "";
  for (let i = 1; i < token.length - 1; i++) {
    const ch = token[i]!;
    if (ch === "\\") {
      if (i + 1 >= token.length - 1) throw new Error(`line ${lineNo}: unterminated escape`);
      const next = token[++i]!;
      if (next === "\\") out += "\\";
      else if (next === '"') out += '"';
      else if (next === "n") out += "\n";
      else if (next === "0") out += "\0";
      else throw new Error(`line ${lineNo}: unsupported escape \\${next}`);
    } else if (ch === '"') {
      throw new Error(`line ${lineNo}: unexpected quote inside string`);
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Parse RV32I + M text assembly and emit through Asm.
 * Symbols are byte offsets from the start of the image.
 */
export function assemble(source: string): { bytes: Uint8Array; symbols: Map<string, number> } {
  const asm = new Asm();
  const lines = source.split(/\r?\n/);
  const lineByOffset = new Map<number, number>();
  const labelRefs: { line: number; label: string; at: number }[] = [];

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNo = idx + 1;
    let text = stripComment(lines[idx]!).trim();
    if (!text) continue;

    // Leading label(s): name:
    while (text) {
      const colonIdx = text.indexOf(":");
      const quoteIdx = text.indexOf('"');
      if (colonIdx === -1 || (quoteIdx !== -1 && quoteIdx < colonIdx)) break;
      const before = text.slice(0, colonIdx);
      if (/\s/.test(before)) break;
      const name = parseLabel(before, lineNo);
      try {
        asm.label(name);
      } catch (error) {
        throw new Error(`line ${lineNo}: ${error instanceof Error ? error.message : String(error)}`);
      }
      text = text.slice(colonIdx + 1).trim();
    }
    if (!text) continue;

    const spaceIdx = text.search(/\s/);
    const op = spaceIdx === -1 ? text : text.slice(0, spaceIdx);
    const rest = spaceIdx === -1 ? "" : text.slice(spaceIdx + 1);
    const args = splitOperands(rest, lineNo);
    const at = asm.here();
    lineByOffset.set(at, lineNo);

    if (op === ".ascii") {
      expectArity(op, args, 2, lineNo);
      const name = parseLabel(args[0]!, lineNo);
      const str = parseQuotedString(args[1]!, lineNo);
      try {
        asm.ascii(name, str);
      } catch (error) {
        throw new Error(`line ${lineNo}: ${error instanceof Error ? error.message : String(error)}`);
      }
      continue;
    }

    if (op === ".space") {
      expectArity(op, args, 2, lineNo);
      const name = parseLabel(args[0]!, lineNo);
      const nbytes = parseImm(args[1]!, 0, 0xffffffff, lineNo);
      try {
        asm.space(name, nbytes);
      } catch (error) {
        throw new Error(`line ${lineNo}: ${error instanceof Error ? error.message : String(error)}`);
      }
      continue;
    }

    if (op === ".word") {
      if (args.length === 0) throw new Error(`line ${lineNo}: .word expects at least 1 operand`);
      for (const token of args) {
        const val = parseImm(token, -0x80000000, 0xffffffff, lineNo);
        asm.word(val);
      }
      continue;
    }

    if (R_OPS.has(op as never)) {
      expectArity(op, args, 3, lineNo);
      const rd = parseReg(args[0]!, lineNo);
      const rs1 = parseReg(args[1]!, lineNo);
      const rs2 = parseReg(args[2]!, lineNo);
      (asm[op as keyof Asm] as (rd: number, rs1: number, rs2: number) => void)(rd, rs1, rs2);
      continue;
    }

    if (I_ARITH_OPS.has(op as never)) {
      expectArity(op, args, 3, lineNo);
      const rd = parseReg(args[0]!, lineNo);
      const rs1 = parseReg(args[1]!, lineNo);
      const imm = parseImm(args[2]!, -2048, 2047, lineNo);
      (asm[op as keyof Asm] as (rd: number, rs1: number, imm: number) => void)(rd, rs1, imm);
      continue;
    }

    if (I_SHIFT_OPS.has(op as never)) {
      expectArity(op, args, 3, lineNo);
      const rd = parseReg(args[0]!, lineNo);
      const rs1 = parseReg(args[1]!, lineNo);
      const shamt = parseImm(args[2]!, 0, 31, lineNo);
      (asm[op as keyof Asm] as (rd: number, rs1: number, shamt: number) => void)(rd, rs1, shamt);
      continue;
    }

    if (LOAD_OPS.has(op as never)) {
      expectArity(op, args, 2, lineNo);
      const rd = parseReg(args[0]!, lineNo);
      const { off, rs1 } = parseMem(args[1]!, lineNo);
      (asm[op as keyof Asm] as (rd: number, off: number, rs1: number) => void)(rd, off, rs1);
      continue;
    }

    if (STORE_OPS.has(op as never)) {
      expectArity(op, args, 2, lineNo);
      const rs2 = parseReg(args[0]!, lineNo);
      const { off, rs1 } = parseMem(args[1]!, lineNo);
      (asm[op as keyof Asm] as (rs2: number, off: number, rs1: number) => void)(rs2, off, rs1);
      continue;
    }

    if (BRANCH_OPS.has(op as never)) {
      expectArity(op, args, 3, lineNo);
      const rs1 = parseReg(args[0]!, lineNo);
      const rs2 = parseReg(args[1]!, lineNo);
      const label = parseLabel(args[2]!, lineNo);
      labelRefs.push({ line: lineNo, label, at });
      (asm[op as keyof Asm] as (rs1: number, rs2: number, label: string) => void)(rs1, rs2, label);
      continue;
    }

    switch (op) {
      case "jal": {
        expectArity(op, args, 2, lineNo);
        const rd = parseReg(args[0]!, lineNo);
        const label = parseLabel(args[1]!, lineNo);
        labelRefs.push({ line: lineNo, label, at });
        asm.jal(rd, label);
        break;
      }
      case "j": {
        expectArity(op, args, 1, lineNo);
        const label = parseLabel(args[0]!, lineNo);
        labelRefs.push({ line: lineNo, label, at });
        asm.j(label);
        break;
      }
      case "call": {
        expectArity(op, args, 1, lineNo);
        const label = parseLabel(args[0]!, lineNo);
        labelRefs.push({ line: lineNo, label, at });
        asm.call(label);
        break;
      }
      case "jalr": {
        expectArity(op, args, 3, lineNo);
        const rd = parseReg(args[0]!, lineNo);
        const rs1 = parseReg(args[1]!, lineNo);
        const imm = parseImm(args[2]!, -2048, 2047, lineNo);
        asm.jalr(rd, rs1, imm);
        break;
      }
      case "ret":
        expectArity(op, args, 0, lineNo);
        asm.ret();
        break;
      case "mv": {
        expectArity(op, args, 2, lineNo);
        asm.mv(parseReg(args[0]!, lineNo), parseReg(args[1]!, lineNo));
        break;
      }
      case "li": {
        expectArity(op, args, 2, lineNo);
        const rd = parseReg(args[0]!, lineNo);
        const imm = parseImm(args[1]!, -0x80000000, 0xffffffff, lineNo);
        asm.li(rd, imm);
        break;
      }
      case "la": {
        expectArity(op, args, 2, lineNo);
        const rd = parseReg(args[0]!, lineNo);
        const label = parseLabel(args[1]!, lineNo);
        labelRefs.push({ line: lineNo, label, at });
        asm.la(rd, label);
        break;
      }
      case "lui": {
        expectArity(op, args, 2, lineNo);
        const rd = parseReg(args[0]!, lineNo);
        const imm = parseImm(args[1]!, 0, 0xfffff, lineNo);
        asm.lui(rd, imm);
        break;
      }
      case "auipc": {
        expectArity(op, args, 2, lineNo);
        const rd = parseReg(args[0]!, lineNo);
        const imm = parseImm(args[1]!, 0, 0xfffff, lineNo);
        asm.auipc(rd, imm);
        break;
      }
      case "nop":
        expectArity(op, args, 0, lineNo);
        asm.addi(0, 0, 0);
        break;
      default:
        throw new Error(`line ${lineNo}: unknown instruction "${op}"`);
    }
  }

  if (asm.here() === 0) {
    throw new Error("line 1: empty program");
  }

  let bytes: Uint8Array;
  try {
    bytes = asm.finish();
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const fromMatch = /from (\d+)$/.exec(msg);
    if (fromMatch) {
      const line = lineByOffset.get(Number(fromMatch[1]));
      if (line !== undefined) throw new Error(`line ${line}: ${msg}`);
    }
    const undefMatch = /^(?:undefined label|odd branch to) (.+)$/.exec(msg);
    if (undefMatch) {
      const ref = labelRefs.find((r) => r.label === undefMatch[1]);
      if (ref) throw new Error(`line ${ref.line}: ${msg}`);
    }
    throw new Error(msg);
  }

  return { bytes, symbols: new Map(asm.labels) };
}
