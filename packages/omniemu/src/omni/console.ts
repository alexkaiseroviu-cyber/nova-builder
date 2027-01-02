import type { Cpu } from "./cpu.ts";
import { MAX_COLS, MAX_ROWS } from "./layout.ts";

function clamp(value: number, max: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.min(max, value >>> 0);
}

/** Host view of the guest text buffer. This is memory, not a second console device. */
export function readConsole(cpu: Cpu): string {
  if (!cpu.symbols.has("hist")) return "";
  const cols = clamp(cpu.readU32(cpu.sym("cols")), MAX_COLS);
  const hrows = clamp(cpu.readU32(cpu.sym("hrows")), MAX_ROWS);
  const row = clamp(cpu.readU32(cpu.sym("row")), MAX_ROWS);
  const col = clamp(cpu.readU32(cpu.sym("col")), MAX_COLS);
  const llen = clamp(cpu.readU32(cpu.sym("llen")), 63);
  const base = cpu.sym("hist");
  const lines: string[] = [];
  const complete = Math.min(row, hrows);
  for (let r = 0; r < complete; r++) {
    let text = "";
    for (let c = 0; c < cols; c++) {
      const ch = cpu.readU8(base + r * MAX_COLS + c);
      if (ch === 0) break;
      text += String.fromCharCode(ch);
    }
    lines.push(text);
  }
  if (row < hrows && col > 0) {
    let text = "";
    for (let c = 0; c < col && c < cols; c++) {
      const ch = cpu.readU8(base + row * MAX_COLS + c);
      if (ch === 0) break;
      text += String.fromCharCode(ch);
    }
    if (text) lines.push(text);
  }
  let input = "> ";
  const line = cpu.sym("line");
  for (let i = 0; i < llen; i++) input += String.fromCharCode(cpu.readU8(line + i));
  return `${lines.join("\n")}\n${input}`;
}
