/** Shared machine map for the Lattice RV32 hart and the Cinder monitor. */

export const RAM_BASE = 0x80000000;

/** History stride. The guest clamps the visible width to this. */
export const MAX_COLS = 40;
/** Text rows including the input line. */
export const MAX_ROWS = 22;

export const DEV = {
  KBD_DATA: 0x10000000,
  MOUSE_X: 0x10000004,
  MOUSE_Y: 0x10000008,
  MOUSE_BTN: 0x1000000c,
  TIME_MS: 0x10000010,
  DISP_W: 0x10000014,
  DISP_H: 0x10000018,
  HALT: 0x1000001c,
  RAM_SIZE: 0x10000024,
  BLIT_X: 0x10001000,
  BLIT_Y: 0x10001004,
  BLIT_W: 0x10001008,
  BLIT_H: 0x1000100c,
  BLIT_COLOR: 0x10001010,
  /** Write 1 to fill the rect in X/Y/W/H with COLOR. */
  BLIT_OP: 0x10001014,
  /** Write a code point to draw one glyph at X/Y in COLOR. */
  BLIT_CH: 0x10001018,
  DISK_LBA: 0x10002000,
  DISK_ADDR: 0x10002004,
  /** 1 = read 512 bytes into DISK_ADDR, 2 = write 512 bytes from it. */
  DISK_CMD: 0x10002008,
  DISK_STAT: 0x1000200c,
  DISK_COUNT: 0x10002010,
} as const;

/** Guest framebuffer palette. Not UI chrome. */
export const PAL = {
  bg: 0x101418,
  bar: 0x1a2128,
  fg: 0xd7dce3,
  dim: 0x8b949e,
  rule: 0x2c3640,
} as const;

export const X = {
  zero: 0,
  ra: 1,
  sp: 2,
  gp: 3,
  tp: 4,
  t0: 5,
  t1: 6,
  t2: 7,
  s0: 8,
  s1: 9,
  a0: 10,
  a1: 11,
  a2: 12,
  a3: 13,
  a4: 14,
  a5: 15,
  a6: 16,
  a7: 17,
  s2: 18,
  s3: 19,
  s4: 20,
  s5: 21,
  s6: 22,
  s7: 23,
  s8: 24,
  s9: 25,
  s10: 26,
  s11: 27,
  t3: 28,
  t4: 29,
  t5: 30,
  t6: 31,
} as const;

export const LIMITS = {
  maxRunning: 2,
  maxRamKB: 2048,
  frameBudget: 140_000,
} as const;

export function sext(value: number, bits: number): number {
  const sign = 1 << (bits - 1);
  const masked = value & ((1 << bits) - 1);
  return (masked ^ sign) - sign;
}

/** Split a 32-bit immediate the way LUI/ADDI pairs require. */
export function splitImm(imm: number): { hi: number; lo: number } {
  const s = imm | 0;
  let lo = s & 0xfff;
  if (lo & 0x800) lo -= 0x1000;
  const hi = ((s - lo) >> 12) & 0xfffff;
  return { hi, lo };
}
