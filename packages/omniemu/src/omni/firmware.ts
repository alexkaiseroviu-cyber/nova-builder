import { Asm, frameSize } from "./asm.ts";
import type { FirmwareImage } from "./cpu.ts";
import { MAGIC } from "./disk.ts";
import { DEV, MAX_COLS, MAX_ROWS, PAL, RAM_BASE, X } from "./layout.ts";

let cached: FirmwareImage | null = null;

export function getFirmware(): FirmwareImage {
  if (!cached) cached = buildFirmware();
  return cached;
}

function begin(a: Asm, regs: number[]): number {
  const n = frameSize(regs.length);
  if (n !== 0) a.addi(X.sp, X.sp, -n);
  regs.forEach((reg, index) => a.sw(reg, index * 4, X.sp));
  return n;
}

function end(a: Asm, regs: number[], n: number): void {
  regs.forEach((reg, index) => a.lw(reg, index * 4, X.sp));
  if (n !== 0) a.addi(X.sp, X.sp, n);
  a.ret();
}

export function buildFirmware(): FirmwareImage {
  const a = new Asm();

  a.label("start");
  a.li(X.t0, DEV.RAM_SIZE);
  a.lw(X.t1, 0, X.t0);
  a.li(X.t0, RAM_BASE);
  a.add(X.sp, X.t0, X.t1);
  a.addi(X.sp, X.sp, -16);
  a.andi(X.sp, X.sp, -16);

  a.li(X.t0, DEV.DISP_W);
  a.lw(X.t1, 0, X.t0);
  a.la(X.t0, "fbw");
  a.sw(X.t1, 0, X.t0);
  a.li(X.t0, DEV.DISP_H);
  a.lw(X.t1, 0, X.t0);
  a.la(X.t0, "fbh");
  a.sw(X.t1, 0, X.t0);

  a.la(X.t0, "fbw");
  a.lw(X.t1, 0, X.t0);
  a.addi(X.t1, X.t1, -16);
  a.li(X.t2, 8);
  a.divu(X.t1, X.t1, X.t2);
  a.li(X.t2, MAX_COLS);
  a.bltu(X.t1, X.t2, "cols_ok");
  a.mv(X.t1, X.t2);
  a.label("cols_ok");
  a.la(X.t0, "cols");
  a.sw(X.t1, 0, X.t0);

  a.la(X.t0, "fbh");
  a.lw(X.t1, 0, X.t0);
  a.addi(X.t1, X.t1, -20);
  a.li(X.t2, 8);
  a.divu(X.t1, X.t1, X.t2);
  a.li(X.t2, 4);
  a.bgeu(X.t1, X.t2, "rows_min_ok");
  a.mv(X.t1, X.t2);
  a.label("rows_min_ok");
  a.li(X.t2, MAX_ROWS);
  a.bltu(X.t1, X.t2, "rows_max_ok");
  a.mv(X.t1, X.t2);
  a.label("rows_max_ok");
  a.la(X.t0, "trows");
  a.sw(X.t1, 0, X.t0);
  a.addi(X.t1, X.t1, -1);
  a.la(X.t0, "hrows");
  a.sw(X.t1, 0, X.t0);

  a.la(X.t0, "last_mx");
  a.li(X.t1, -1);
  a.sw(X.t1, 0, X.t0);
  a.la(X.t0, "last_my");
  a.sw(X.t1, 0, X.t0);

  a.la(X.a0, "banner");
  a.call("print_str");
  a.j("loop");

  a.label("loop");
  a.call("poll_input");
  a.call("poll_pointer");
  a.la(X.t0, "dirty");
  a.lw(X.t1, 0, X.t0);
  a.beq(X.t1, X.zero, "loop");
  a.sw(X.zero, 0, X.t0);
  a.call("redraw");
  a.j("loop");

  emitPrintChar(a);
  emitNewline(a);
  emitScroll(a);
  emitPrintStr(a);
  emitPrintHex(a);
  emitPrintDec(a);
  emitBlit(a);
  emitDrawStr(a);
  emitRedraw(a);
  emitPollInput(a);
  emitExec(a);
  emitPollPointer(a);
  emitDiskOps(a);
  emitStrings(a);
  emitBss(a);

  const bytes = a.finish();
  const symbols = new Map<string, number>();
  for (const [name, offset] of a.labels) symbols.set(name, RAM_BASE + offset);
  return { bytes, symbols };
}

function emitPrintChar(a: Asm): void {
  a.label("print_char");
  const saved = [X.ra, X.s0];
  const n = begin(a, saved);
  a.mv(X.s0, X.a0);
  a.li(X.t0, 10);
  a.beq(X.s0, X.t0, "pc_nl");
  a.la(X.t0, "hist");
  a.la(X.t1, "row");
  a.lw(X.t1, 0, X.t1);
  a.li(X.t2, MAX_COLS);
  a.mul(X.t1, X.t1, X.t2);
  a.add(X.t0, X.t0, X.t1);
  a.la(X.t1, "col");
  a.lw(X.t1, 0, X.t1);
  a.add(X.t0, X.t0, X.t1);
  a.sb(X.s0, 0, X.t0);
  a.la(X.t0, "col");
  a.lw(X.t1, 0, X.t0);
  a.addi(X.t1, X.t1, 1);
  a.la(X.t2, "cols");
  a.lw(X.t2, 0, X.t2);
  a.bge(X.t1, X.t2, "pc_wrap");
  a.sw(X.t1, 0, X.t0);
  a.j("pc_dirty");
  a.label("pc_wrap");
  a.call("newline_raw");
  a.j("pc_dirty");
  a.label("pc_nl");
  a.call("newline_raw");
  a.label("pc_dirty");
  a.li(X.t0, 1);
  a.la(X.t1, "dirty");
  a.sw(X.t0, 0, X.t1);
  end(a, saved, n);
}

function emitNewline(a: Asm): void {
  a.label("newline_raw");
  const saved = [X.ra];
  const n = begin(a, saved);
  a.la(X.t0, "col");
  a.sw(X.zero, 0, X.t0);
  a.la(X.t0, "row");
  a.lw(X.t1, 0, X.t0);
  a.addi(X.t1, X.t1, 1);
  a.la(X.t2, "hrows");
  a.lw(X.t2, 0, X.t2);
  a.blt(X.t1, X.t2, "nl_store");
  a.call("scroll");
  a.la(X.t0, "hrows");
  a.lw(X.t1, 0, X.t0);
  a.addi(X.t1, X.t1, -1);
  a.la(X.t0, "row");
  a.label("nl_store");
  a.sw(X.t1, 0, X.t0);
  end(a, saved, n);
}

function emitScroll(a: Asm): void {
  a.label("scroll");
  a.la(X.t3, "hrows");
  a.lw(X.t3, 0, X.t3);
  a.addi(X.t3, X.t3, -1);
  a.li(X.t4, MAX_COLS);
  a.mul(X.t3, X.t3, X.t4);
  a.la(X.t0, "hist");
  a.addi(X.t1, X.t0, MAX_COLS);
  a.mv(X.t2, X.t3);
  a.label("scroll_loop");
  a.beq(X.t2, X.zero, "scroll_clear");
  a.lbu(X.t5, 0, X.t1);
  a.sb(X.t5, 0, X.t0);
  a.addi(X.t0, X.t0, 1);
  a.addi(X.t1, X.t1, 1);
  a.addi(X.t2, X.t2, -1);
  a.j("scroll_loop");
  a.label("scroll_clear");
  a.li(X.t2, MAX_COLS);
  a.label("scroll_z");
  a.beq(X.t2, X.zero, "scroll_done");
  a.sb(X.zero, 0, X.t0);
  a.addi(X.t0, X.t0, 1);
  a.addi(X.t2, X.t2, -1);
  a.j("scroll_z");
  a.label("scroll_done");
  a.ret();
}

function emitPrintStr(a: Asm): void {
  a.label("print_str");
  const saved = [X.ra, X.s0];
  const n = begin(a, saved);
  a.mv(X.s0, X.a0);
  a.label("ps_loop");
  a.lbu(X.a0, 0, X.s0);
  a.beq(X.a0, X.zero, "ps_done");
  a.call("print_char");
  a.addi(X.s0, X.s0, 1);
  a.j("ps_loop");
  a.label("ps_done");
  end(a, saved, n);
}

function emitPrintHex(a: Asm): void {
  a.label("print_hex");
  const saved = [X.ra, X.s0, X.s1];
  const n = begin(a, saved);
  a.mv(X.s1, X.a0);
  a.li(X.s0, 28);
  a.label("ph_loop");
  a.srl(X.t0, X.s1, X.s0);
  a.andi(X.t0, X.t0, 15);
  a.li(X.t1, 10);
  a.blt(X.t0, X.t1, "ph_digit");
  a.addi(X.t0, X.t0, 87);
  a.j("ph_emit");
  a.label("ph_digit");
  a.addi(X.t0, X.t0, 48);
  a.label("ph_emit");
  a.mv(X.a0, X.t0);
  a.call("print_char");
  a.addi(X.s0, X.s0, -4);
  a.bge(X.s0, X.zero, "ph_loop");
  end(a, saved, n);
}

function emitPrintDec(a: Asm): void {
  a.label("print_dec");
  const saved = [X.ra, X.s0, X.s1];
  const n = begin(a, saved);
  a.mv(X.s0, X.a0);
  a.li(X.t0, 10);
  a.bltu(X.s0, X.t0, "pd_digit");
  a.divu(X.a0, X.s0, X.t0);
  a.remu(X.s1, X.s0, X.t0);
  a.call("print_dec");
  a.mv(X.a0, X.s1);
  a.label("pd_digit");
  a.addi(X.a0, X.a0, 48);
  a.call("print_char");
  end(a, saved, n);
}

function emitBlit(a: Asm): void {
  a.label("blit_fill");
  a.li(X.t0, DEV.BLIT_X);
  a.sw(X.a0, 0, X.t0);
  a.li(X.t0, DEV.BLIT_Y);
  a.sw(X.a1, 0, X.t0);
  a.li(X.t0, DEV.BLIT_W);
  a.sw(X.a2, 0, X.t0);
  a.li(X.t0, DEV.BLIT_H);
  a.sw(X.a3, 0, X.t0);
  a.li(X.t0, DEV.BLIT_COLOR);
  a.sw(X.a4, 0, X.t0);
  a.li(X.t0, DEV.BLIT_OP);
  a.li(X.t1, 1);
  a.sw(X.t1, 0, X.t0);
  a.ret();

  a.label("blit_glyph");
  a.li(X.t0, DEV.BLIT_X);
  a.sw(X.a0, 0, X.t0);
  a.li(X.t0, DEV.BLIT_Y);
  a.sw(X.a1, 0, X.t0);
  a.li(X.t0, DEV.BLIT_COLOR);
  a.sw(X.a3, 0, X.t0);
  a.li(X.t0, DEV.BLIT_CH);
  a.sw(X.a2, 0, X.t0);
  a.ret();
}

function emitDrawStr(a: Asm): void {
  a.label("draw_str");
  const saved = [X.ra, X.s0, X.s1, X.s2, X.s3];
  const n = begin(a, saved);
  a.mv(X.s0, X.a0);
  a.mv(X.s1, X.a1);
  a.mv(X.s2, X.a2);
  a.mv(X.s3, X.a3);
  a.label("ds_loop");
  a.lbu(X.t0, 0, X.s0);
  a.beq(X.t0, X.zero, "ds_done");
  a.mv(X.a0, X.s1);
  a.mv(X.a1, X.s2);
  a.lbu(X.a2, 0, X.s0);
  a.mv(X.a3, X.s3);
  a.call("blit_glyph");
  a.addi(X.s1, X.s1, 8);
  a.addi(X.s0, X.s0, 1);
  a.j("ds_loop");
  a.label("ds_done");
  end(a, saved, n);
}

function emitRedraw(a: Asm): void {
  a.label("redraw");
  const saved = [X.ra, X.s0, X.s1, X.s2, X.s3, X.s4];
  const n = begin(a, saved);
  a.li(X.a0, 0);
  a.li(X.a1, 0);
  a.la(X.t0, "fbw");
  a.lw(X.a2, 0, X.t0);
  a.la(X.t0, "fbh");
  a.lw(X.a3, 0, X.t0);
  a.li(X.a4, PAL.bg);
  a.call("blit_fill");

  a.li(X.a0, 0);
  a.li(X.a1, 0);
  a.la(X.t0, "fbw");
  a.lw(X.a2, 0, X.t0);
  a.li(X.a3, 16);
  a.li(X.a4, PAL.bar);
  a.call("blit_fill");

  a.li(X.a0, 0);
  a.li(X.a1, 16);
  a.la(X.t0, "fbw");
  a.lw(X.a2, 0, X.t0);
  a.li(X.a3, 1);
  a.li(X.a4, PAL.rule);
  a.call("blit_fill");

  a.la(X.a0, "title");
  a.li(X.a1, 8);
  a.li(X.a2, 4);
  a.li(X.a3, PAL.fg);
  a.call("draw_str");

  a.la(X.t0, "fbw");
  a.lw(X.a1, 0, X.t0);
  a.addi(X.a1, X.a1, -40);
  a.la(X.a0, "arch_label");
  a.li(X.a2, 4);
  a.li(X.a3, PAL.dim);
  a.call("draw_str");

  a.li(X.s0, 0);
  a.label("rd_row");
  a.la(X.t0, "hrows");
  a.lw(X.t0, 0, X.t0);
  a.bge(X.s0, X.t0, "rd_input");
  a.li(X.s1, 0);
  a.label("rd_col");
  a.la(X.t0, "cols");
  a.lw(X.t0, 0, X.t0);
  a.bge(X.s1, X.t0, "rd_next_row");
  a.la(X.t0, "hist");
  a.li(X.t1, MAX_COLS);
  a.mul(X.t1, X.s0, X.t1);
  a.add(X.t1, X.t1, X.s1);
  a.add(X.t0, X.t0, X.t1);
  a.lbu(X.s2, 0, X.t0);
  a.beq(X.s2, X.zero, "rd_next_col");
  a.li(X.t0, 8);
  a.mul(X.a0, X.s1, X.t0);
  a.addi(X.a0, X.a0, 8);
  a.mul(X.a1, X.s0, X.t0);
  a.addi(X.a1, X.a1, 20);
  a.mv(X.a2, X.s2);
  a.li(X.a3, PAL.fg);
  a.call("blit_glyph");
  a.label("rd_next_col");
  a.addi(X.s1, X.s1, 1);
  a.j("rd_col");
  a.label("rd_next_row");
  a.addi(X.s0, X.s0, 1);
  a.j("rd_row");

  a.label("rd_input");
  a.la(X.t0, "hrows");
  a.lw(X.s0, 0, X.t0);
  a.li(X.t0, 8);
  a.mul(X.s3, X.s0, X.t0);
  a.addi(X.s3, X.s3, 20);
  a.la(X.a0, "prompt");
  a.li(X.a1, 8);
  a.mv(X.a2, X.s3);
  a.li(X.a3, PAL.dim);
  a.call("draw_str");

  a.li(X.s1, 0);
  a.label("rd_in");
  a.la(X.t0, "llen");
  a.lw(X.t0, 0, X.t0);
  a.bge(X.s1, X.t0, "rd_cursor");
  a.la(X.t0, "line");
  a.add(X.t0, X.t0, X.s1);
  a.lbu(X.s2, 0, X.t0);
  a.li(X.t1, 8);
  a.mul(X.a0, X.s1, X.t1);
  a.addi(X.a0, X.a0, 24);
  a.mv(X.a1, X.s3);
  a.mv(X.a2, X.s2);
  a.li(X.a3, PAL.fg);
  a.call("blit_glyph");
  a.addi(X.s1, X.s1, 1);
  a.j("rd_in");

  a.label("rd_cursor");
  a.la(X.t0, "llen");
  a.lw(X.t0, 0, X.t0);
  a.li(X.t1, 8);
  a.mul(X.a0, X.t0, X.t1);
  a.addi(X.a0, X.a0, 24);
  a.mv(X.a1, X.s3);
  a.li(X.a2, 6);
  a.li(X.a3, 7);
  a.li(X.a4, PAL.fg);
  a.call("blit_fill");

  a.li(X.t0, DEV.MOUSE_X);
  a.lw(X.a0, 0, X.t0);
  a.li(X.t0, DEV.MOUSE_Y);
  a.lw(X.a1, 0, X.t0);
  a.li(X.a2, 5);
  a.li(X.a3, 5);
  a.li(X.a4, PAL.fg);
  a.call("blit_fill");
  end(a, saved, n);
}

function emitPollInput(a: Asm): void {
  a.label("poll_input");
  const saved = [X.ra, X.s0];
  const n = begin(a, saved);
  a.li(X.t0, DEV.KBD_DATA);
  a.lw(X.s0, 0, X.t0);
  a.beq(X.s0, X.zero, "poll_in_done");
  a.li(X.t0, 13);
  a.beq(X.s0, X.t0, "poll_enter");
  a.li(X.t0, 8);
  a.beq(X.s0, X.t0, "poll_bs");
  a.li(X.t0, 27);
  a.beq(X.s0, X.t0, "poll_esc");
  a.li(X.t0, 32);
  a.blt(X.s0, X.t0, "poll_in_done");
  a.li(X.t0, 126);
  a.blt(X.t0, X.s0, "poll_in_done");

  a.la(X.t0, "llen");
  a.lw(X.t1, 0, X.t0);
  a.li(X.t2, 60);
  a.bge(X.t1, X.t2, "poll_in_dirty");
  a.la(X.t3, "line");
  a.add(X.t3, X.t3, X.t1);
  a.sb(X.s0, 0, X.t3);
  a.addi(X.t1, X.t1, 1);
  a.sw(X.t1, 0, X.t0);
  a.la(X.t3, "line");
  a.add(X.t3, X.t3, X.t1);
  a.sb(X.zero, 0, X.t3);
  a.j("poll_in_dirty");

  a.label("poll_bs");
  a.la(X.t0, "llen");
  a.lw(X.t1, 0, X.t0);
  a.beq(X.t1, X.zero, "poll_in_done");
  a.addi(X.t1, X.t1, -1);
  a.sw(X.t1, 0, X.t0);
  a.la(X.t3, "line");
  a.add(X.t3, X.t3, X.t1);
  a.sb(X.zero, 0, X.t3);
  a.j("poll_in_dirty");

  a.label("poll_esc");
  a.la(X.t0, "llen");
  a.sw(X.zero, 0, X.t0);
  a.la(X.t0, "line");
  a.sb(X.zero, 0, X.t0);
  a.j("poll_in_dirty");

  a.label("poll_enter");
  a.call("exec_line");
  a.la(X.t0, "llen");
  a.sw(X.zero, 0, X.t0);
  a.la(X.t0, "line");
  a.sb(X.zero, 0, X.t0);
  a.j("poll_in_dirty");

  a.label("poll_in_dirty");
  a.li(X.t0, 1);
  a.la(X.t1, "dirty");
  a.sw(X.t0, 0, X.t1);
  a.label("poll_in_done");
  end(a, saved, n);
}

function checkCmd(a: Asm, label: string, dest: string, next: string): void {
  a.la(X.a0, "line");
  a.la(X.a1, label);
  a.call("starts_with");
  a.beq(X.a0, X.zero, next);
  a.la(X.t0, "argp");
  a.sw(X.a1, 0, X.t0);
  a.j(dest);
  a.label(next);
}

function emitExec(a: Asm): void {
  a.label("exec_line");
  const saved = [X.ra];
  const n = begin(a, saved);
  a.la(X.t0, "line");
  a.lbu(X.t1, 0, X.t0);
  a.beq(X.t1, X.zero, "exec_done");
  checkCmd(a, "cmd_help", "do_help", "nx_clear");
  checkCmd(a, "cmd_clear", "do_clear", "nx_uname");
  checkCmd(a, "cmd_uname", "do_uname", "nx_free");
  checkCmd(a, "cmd_free", "do_free", "nx_ls");
  checkCmd(a, "cmd_ls", "do_ls", "nx_cat");
  checkCmd(a, "cmd_cat", "do_cat", "nx_peek");
  checkCmd(a, "cmd_peek", "do_peek", "nx_echo");
  checkCmd(a, "cmd_echo", "do_echo", "nx_rm");
  checkCmd(a, "cmd_rm", "do_rm", "nx_halt");
  checkCmd(a, "cmd_halt", "do_halt", "nx_unknown");
  a.j("do_unknown");
  a.label("exec_done");
  end(a, saved, n);

  a.label("do_help");
  a.la(X.a0, "msg_help");
  a.call("print_str");
  a.j("exec_done");

  a.label("do_clear");
  a.la(X.t0, "hist");
  a.li(X.t1, MAX_COLS * MAX_ROWS);
  a.label("clr_loop");
  a.beq(X.t1, X.zero, "clr_done");
  a.sb(X.zero, 0, X.t0);
  a.addi(X.t0, X.t0, 1);
  a.addi(X.t1, X.t1, -1);
  a.j("clr_loop");
  a.label("clr_done");
  a.la(X.t0, "row");
  a.sw(X.zero, 0, X.t0);
  a.la(X.t0, "col");
  a.sw(X.zero, 0, X.t0);
  a.j("exec_done");

  a.label("do_uname");
  a.la(X.a0, "msg_uname");
  a.call("print_str");
  a.j("exec_done");

  a.label("do_free");
  a.la(X.a0, "msg_ram");
  a.call("print_str");
  a.li(X.t0, DEV.RAM_SIZE);
  a.lw(X.a0, 0, X.t0);
  a.call("print_dec");
  a.la(X.a0, "msg_sp");
  a.call("print_str");
  a.mv(X.a0, X.sp);
  a.call("print_hex");
  a.li(X.a0, 10);
  a.call("print_char");
  a.j("exec_done");

  a.label("do_halt");
  a.la(X.t0, "llen");
  a.sw(X.zero, 0, X.t0);
  a.la(X.t0, "line");
  a.sb(X.zero, 0, X.t0);
  a.la(X.a0, "msg_halt");
  a.call("print_str");
  a.call("redraw");
  a.li(X.t0, DEV.HALT);
  a.li(X.t1, 1);
  a.sw(X.t1, 0, X.t0);
  a.j("exec_done");

  a.label("do_echo");
  a.la(X.t0, "argp");
  a.lw(X.a0, 0, X.t0);
  a.call("skip_spaces");
  a.call("print_str");
  a.li(X.a0, 10);
  a.call("print_char");
  a.j("exec_done");

  a.label("do_peek");
  a.la(X.t0, "argp");
  a.lw(X.a0, 0, X.t0);
  a.call("skip_spaces");
  a.call("parse_hex");
  a.beq(X.a1, X.zero, "peek_usage");
  a.lw(X.a0, 0, X.a0);
  a.call("print_hex");
  a.li(X.a0, 10);
  a.call("print_char");
  a.j("exec_done");
  a.label("peek_usage");
  a.la(X.a0, "msg_peek_usage");
  a.call("print_str");
  a.j("exec_done");

  emitLs(a);
  emitCat(a);
  emitRm(a);
  emitParseHex(a);
  emitStartsWith(a);
  emitSkip(a);
  emitStreq(a);
  emitMemcpy(a);

  a.label("do_unknown");
  a.la(X.a0, "msg_unknown");
  a.call("print_str");
  a.j("exec_done");

  a.label("do_disk_err");
  a.la(X.a0, "msg_disk_err");
  a.call("print_str");
  a.j("exec_done");

  a.label("do_bad_disk");
  a.la(X.a0, "msg_bad_disk");
  a.call("print_str");
  a.j("exec_done");
}

function emitLs(a: Asm): void {
  a.label("do_ls");
  a.li(X.a0, 0);
  a.la(X.a1, "secbuf");
  a.call("read_sec");
  a.bne(X.a0, X.zero, "do_disk_err");
  a.la(X.t0, "secbuf");
  a.lw(X.t1, 0, X.t0);
  a.li(X.t2, MAGIC);
  a.bne(X.t1, X.t2, "do_bad_disk");
  a.lw(X.s1, 4, X.t0);
  a.beq(X.s1, X.zero, "ls_empty");
  a.li(X.s0, 0);
  a.label("ls_loop");
  a.bgeu(X.s0, X.s1, "ls_done");
  a.li(X.t0, 40);
  a.mul(X.t0, X.s0, X.t0);
  a.addi(X.t0, X.t0, 16);
  a.la(X.t1, "secbuf");
  a.add(X.a0, X.t1, X.t0);
  a.call("print_str");
  a.la(X.a0, "msg_space");
  a.call("print_str");
  a.li(X.t0, 40);
  a.mul(X.t0, X.s0, X.t0);
  a.addi(X.t0, X.t0, 48);
  a.la(X.t1, "secbuf");
  a.add(X.t1, X.t1, X.t0);
  a.lw(X.a0, 0, X.t1);
  a.call("print_dec");
  a.li(X.a0, 10);
  a.call("print_char");
  a.addi(X.s0, X.s0, 1);
  a.j("ls_loop");
  a.label("ls_empty");
  a.la(X.a0, "msg_empty");
  a.call("print_str");
  a.label("ls_done");
  a.j("exec_done");
}

function emitCat(a: Asm): void {
  a.label("do_cat");
  a.la(X.t0, "argp");
  a.lw(X.a0, 0, X.t0);
  a.call("skip_spaces");
  a.la(X.t0, "argp");
  a.sw(X.a0, 0, X.t0);
  a.lbu(X.t1, 0, X.a0);
  a.beq(X.t1, X.zero, "cat_usage");
  a.li(X.a0, 0);
  a.la(X.a1, "secbuf");
  a.call("read_sec");
  a.bne(X.a0, X.zero, "do_disk_err");
  a.la(X.t0, "secbuf");
  a.lw(X.t1, 0, X.t0);
  a.li(X.t2, MAGIC);
  a.bne(X.t1, X.t2, "do_bad_disk");
  a.lw(X.s1, 4, X.t0);
  a.li(X.s0, 0);
  a.label("cat_find");
  a.bgeu(X.s0, X.s1, "cat_missing");
  a.li(X.t0, 40);
  a.mul(X.t0, X.s0, X.t0);
  a.addi(X.t0, X.t0, 16);
  a.la(X.t1, "secbuf");
  a.add(X.a0, X.t1, X.t0);
  a.la(X.t2, "argp");
  a.lw(X.a1, 0, X.t2);
  a.call("streq");
  a.bne(X.a0, X.zero, "cat_found");
  a.addi(X.s0, X.s0, 1);
  a.j("cat_find");

  a.label("cat_found");
  a.li(X.t0, 40);
  a.mul(X.t0, X.s0, X.t0);
  a.addi(X.t0, X.t0, 16);
  a.la(X.t1, "secbuf");
  a.add(X.t1, X.t1, X.t0);
  a.lw(X.s2, 28, X.t1);
  a.lw(X.s3, 32, X.t1);
  a.li(X.s4, 0);
  a.li(X.t0, 4096);
  a.bltu(X.s3, X.t0, "cat_size_ok");
  a.li(X.s3, 4096);
  a.li(X.s4, 1);
  a.label("cat_size_ok");
  a.la(X.t0, "catlen");
  a.sw(X.s3, 0, X.t0);
  a.la(X.s5, "catbuf");
  a.label("cat_rd");
  a.beq(X.s3, X.zero, "cat_print");
  a.mv(X.a0, X.s2);
  a.mv(X.a1, X.s5);
  a.call("read_sec");
  a.bne(X.a0, X.zero, "do_disk_err");
  a.addi(X.s2, X.s2, 1);
  a.addi(X.s5, X.s5, 512);
  a.li(X.t0, 512);
  a.bltu(X.s3, X.t0, "cat_last");
  a.sub(X.s3, X.s3, X.t0);
  a.j("cat_rd");
  a.label("cat_last");
  a.li(X.s3, 0);
  a.j("cat_rd");

  a.label("cat_print");
  a.li(X.s0, 0);
  a.la(X.t0, "catlen");
  a.lw(X.s1, 0, X.t0);
  a.label("cat_pr");
  a.bgeu(X.s0, X.s1, "cat_pr_done");
  a.la(X.t0, "catbuf");
  a.add(X.t0, X.t0, X.s0);
  a.lbu(X.a0, 0, X.t0);
  a.li(X.t1, 10);
  a.beq(X.a0, X.t1, "cat_emit");
  a.li(X.t1, 32);
  a.bgeu(X.a0, X.t1, "cat_emit");
  a.li(X.a0, 46);
  a.label("cat_emit");
  a.call("print_char");
  a.addi(X.s0, X.s0, 1);
  a.j("cat_pr");
  a.label("cat_pr_done");
  a.li(X.a0, 10);
  a.call("print_char");
  a.beq(X.s4, X.zero, "cat_pr_out");
  a.la(X.a0, "msg_trunc");
  a.call("print_str");
  a.label("cat_pr_out");
  a.j("exec_done");

  a.label("cat_missing");
  a.la(X.a0, "msg_missing");
  a.call("print_str");
  a.j("exec_done");
  a.label("cat_usage");
  a.la(X.a0, "msg_cat_usage");
  a.call("print_str");
  a.j("exec_done");
}

function emitRm(a: Asm): void {
  a.label("do_rm");
  a.la(X.t0, "argp");
  a.lw(X.a0, 0, X.t0);
  a.call("skip_spaces");
  a.la(X.t0, "argp");
  a.sw(X.a0, 0, X.t0);
  a.lbu(X.t1, 0, X.a0);
  a.beq(X.t1, X.zero, "rm_usage");
  a.li(X.a0, 0);
  a.la(X.a1, "secbuf");
  a.call("read_sec");
  a.bne(X.a0, X.zero, "do_disk_err");
  a.la(X.t0, "secbuf");
  a.lw(X.s1, 4, X.t0);
  a.li(X.s0, 0);
  a.label("rm_find");
  a.bgeu(X.s0, X.s1, "rm_missing");
  a.li(X.t0, 40);
  a.mul(X.t0, X.s0, X.t0);
  a.addi(X.t0, X.t0, 16);
  a.la(X.t1, "secbuf");
  a.add(X.a0, X.t1, X.t0);
  a.la(X.t2, "argp");
  a.lw(X.a1, 0, X.t2);
  a.call("streq");
  a.bne(X.a0, X.zero, "rm_found");
  a.addi(X.s0, X.s0, 1);
  a.j("rm_find");

  a.label("rm_found");
  a.addi(X.s2, X.s0, 1);
  a.label("rm_shift");
  a.bgeu(X.s2, X.s1, "rm_finish");
  a.li(X.t0, 40);
  a.mul(X.t1, X.s2, X.t0);
  a.addi(X.t1, X.t1, 16);
  a.addi(X.t2, X.t1, -40);
  a.la(X.a0, "secbuf");
  a.add(X.a0, X.a0, X.t2);
  a.la(X.a1, "secbuf");
  a.add(X.a1, X.a1, X.t1);
  a.li(X.a2, 40);
  a.call("memcpy");
  a.addi(X.s2, X.s2, 1);
  a.j("rm_shift");

  a.label("rm_finish");
  a.addi(X.s1, X.s1, -1);
  a.la(X.t0, "secbuf");
  a.sw(X.s1, 4, X.t0);
  a.li(X.t1, 40);
  a.mul(X.t1, X.s1, X.t1);
  a.addi(X.t1, X.t1, 16);
  a.la(X.t0, "secbuf");
  a.add(X.t0, X.t0, X.t1);
  a.li(X.t2, 40);
  a.label("rm_zero");
  a.beq(X.t2, X.zero, "rm_write");
  a.sb(X.zero, 0, X.t0);
  a.addi(X.t0, X.t0, 1);
  a.addi(X.t2, X.t2, -1);
  a.j("rm_zero");
  a.label("rm_write");
  a.li(X.a0, 0);
  a.la(X.a1, "secbuf");
  a.call("write_sec");
  a.bne(X.a0, X.zero, "do_disk_err");
  a.la(X.a0, "msg_removed");
  a.call("print_str");
  a.j("exec_done");

  a.label("rm_missing");
  a.la(X.a0, "msg_missing");
  a.call("print_str");
  a.j("exec_done");
  a.label("rm_usage");
  a.la(X.a0, "msg_rm_usage");
  a.call("print_str");
  a.j("exec_done");
}

function emitParseHex(a: Asm): void {
  a.label("parse_hex");
  a.lbu(X.t0, 0, X.a0);
  a.li(X.t1, 48);
  a.bne(X.t0, X.t1, "hex_begin");
  a.lbu(X.t0, 1, X.a0);
  a.li(X.t1, 120);
  a.beq(X.t0, X.t1, "hex_skip");
  a.li(X.t1, 88);
  a.beq(X.t0, X.t1, "hex_skip");
  a.j("hex_begin");
  a.label("hex_skip");
  a.addi(X.a0, X.a0, 2);
  a.label("hex_begin");
  a.li(X.t2, 0);
  a.li(X.t3, 0);
  a.label("hex_loop");
  a.lbu(X.t0, 0, X.a0);
  a.beq(X.t0, X.zero, "hex_end");
  a.li(X.t1, 48);
  a.blt(X.t0, X.t1, "hex_end");
  a.li(X.t1, 58);
  a.blt(X.t0, X.t1, "hex_digit");
  a.li(X.t1, 65);
  a.blt(X.t0, X.t1, "hex_end");
  a.li(X.t1, 71);
  a.blt(X.t0, X.t1, "hex_upper");
  a.li(X.t1, 97);
  a.blt(X.t0, X.t1, "hex_end");
  a.li(X.t1, 103);
  a.bge(X.t0, X.t1, "hex_end");
  a.addi(X.t0, X.t0, -87);
  a.j("hex_take");
  a.label("hex_upper");
  a.addi(X.t0, X.t0, -55);
  a.j("hex_take");
  a.label("hex_digit");
  a.addi(X.t0, X.t0, -48);
  a.label("hex_take");
  a.li(X.t1, 8);
  a.bgeu(X.t3, X.t1, "hex_fail");
  a.slli(X.t2, X.t2, 4);
  a.or(X.t2, X.t2, X.t0);
  a.addi(X.t3, X.t3, 1);
  a.addi(X.a0, X.a0, 1);
  a.j("hex_loop");
  a.label("hex_end");
  a.beq(X.t3, X.zero, "hex_fail");
  a.mv(X.a0, X.t2);
  a.li(X.a1, 1);
  a.ret();
  a.label("hex_fail");
  a.li(X.a0, 0);
  a.li(X.a1, 0);
  a.ret();
}

function emitStartsWith(a: Asm): void {
  a.label("starts_with");
  a.mv(X.t2, X.a0);
  a.mv(X.t3, X.a1);
  a.label("sw_loop");
  a.lbu(X.t0, 0, X.t3);
  a.beq(X.t0, X.zero, "sw_bound");
  a.lbu(X.t1, 0, X.t2);
  a.bne(X.t0, X.t1, "sw_no");
  a.addi(X.t2, X.t2, 1);
  a.addi(X.t3, X.t3, 1);
  a.j("sw_loop");
  a.label("sw_bound");
  a.lbu(X.t1, 0, X.t2);
  a.beq(X.t1, X.zero, "sw_yes");
  a.li(X.t0, 32);
  a.bne(X.t1, X.t0, "sw_no");
  a.label("sw_yes");
  a.mv(X.a1, X.t2);
  a.li(X.a0, 1);
  a.ret();
  a.label("sw_no");
  a.li(X.a0, 0);
  a.ret();
}

function emitSkip(a: Asm): void {
  a.label("skip_spaces");
  a.label("sk_loop");
  a.lbu(X.t0, 0, X.a0);
  a.li(X.t1, 32);
  a.bne(X.t0, X.t1, "sk_done");
  a.addi(X.a0, X.a0, 1);
  a.j("sk_loop");
  a.label("sk_done");
  a.ret();
}

function emitStreq(a: Asm): void {
  a.label("streq");
  a.mv(X.t2, X.a0);
  a.mv(X.t3, X.a1);
  a.label("streq_loop");
  a.lbu(X.t0, 0, X.t2);
  a.lbu(X.t1, 0, X.t3);
  a.bne(X.t0, X.t1, "streq_no");
  a.beq(X.t0, X.zero, "streq_yes");
  a.addi(X.t2, X.t2, 1);
  a.addi(X.t3, X.t3, 1);
  a.j("streq_loop");
  a.label("streq_yes");
  a.li(X.a0, 1);
  a.ret();
  a.label("streq_no");
  a.li(X.a0, 0);
  a.ret();
}

function emitMemcpy(a: Asm): void {
  a.label("memcpy");
  a.label("mc_loop");
  a.beq(X.a2, X.zero, "mc_done");
  a.lbu(X.t0, 0, X.a1);
  a.sb(X.t0, 0, X.a0);
  a.addi(X.a0, X.a0, 1);
  a.addi(X.a1, X.a1, 1);
  a.addi(X.a2, X.a2, -1);
  a.j("mc_loop");
  a.label("mc_done");
  a.ret();
}

function emitDiskOps(a: Asm): void {
  a.label("read_sec");
  a.li(X.t0, DEV.DISK_LBA);
  a.sw(X.a0, 0, X.t0);
  a.li(X.t0, DEV.DISK_ADDR);
  a.sw(X.a1, 0, X.t0);
  a.li(X.t0, DEV.DISK_CMD);
  a.li(X.t1, 1);
  a.sw(X.t1, 0, X.t0);
  a.li(X.t0, DEV.DISK_STAT);
  a.lw(X.a0, 0, X.t0);
  a.ret();

  a.label("write_sec");
  a.li(X.t0, DEV.DISK_LBA);
  a.sw(X.a0, 0, X.t0);
  a.li(X.t0, DEV.DISK_ADDR);
  a.sw(X.a1, 0, X.t0);
  a.li(X.t0, DEV.DISK_CMD);
  a.li(X.t1, 2);
  a.sw(X.t1, 0, X.t0);
  a.li(X.t0, DEV.DISK_STAT);
  a.lw(X.a0, 0, X.t0);
  a.ret();
}

function emitPollPointer(a: Asm): void {
  a.label("poll_pointer");
  const saved = [X.ra];
  const n = begin(a, saved);
  a.li(X.t0, DEV.MOUSE_X);
  a.lw(X.t1, 0, X.t0);
  a.li(X.t0, DEV.MOUSE_Y);
  a.lw(X.t2, 0, X.t0);
  a.li(X.t0, DEV.MOUSE_BTN);
  a.lw(X.t3, 0, X.t0);
  a.la(X.t4, "last_mx");
  a.lw(X.t5, 0, X.t4);
  a.la(X.t4, "last_my");
  a.lw(X.t6, 0, X.t4);
  a.la(X.t4, "prev_btn");
  a.lw(X.t4, 0, X.t4);
  a.bne(X.t1, X.t5, "ptr_changed");
  a.bne(X.t2, X.t6, "ptr_changed");
  a.bne(X.t3, X.t4, "ptr_changed");
  a.j("ptr_done");
  a.label("ptr_changed");
  a.la(X.t5, "last_mx");
  a.sw(X.t1, 0, X.t5);
  a.la(X.t5, "last_my");
  a.sw(X.t2, 0, X.t5);
  a.andi(X.t5, X.t3, 1);
  a.andi(X.t6, X.t4, 1);
  a.beq(X.t5, X.zero, "ptr_store");
  a.bne(X.t6, X.zero, "ptr_store");
  a.la(X.a0, "msg_pointer");
  a.call("print_str");
  a.li(X.t0, DEV.MOUSE_X);
  a.lw(X.a0, 0, X.t0);
  a.call("print_dec");
  a.la(X.a0, "msg_space");
  a.call("print_str");
  a.li(X.t0, DEV.MOUSE_Y);
  a.lw(X.a0, 0, X.t0);
  a.call("print_dec");
  a.li(X.a0, 10);
  a.call("print_char");
  a.label("ptr_store");
  a.li(X.t0, DEV.MOUSE_BTN);
  a.lw(X.t3, 0, X.t0);
  a.la(X.t4, "prev_btn");
  a.sw(X.t3, 0, X.t4);
  a.li(X.t0, 1);
  a.la(X.t1, "dirty");
  a.sw(X.t0, 0, X.t1);
  a.label("ptr_done");
  end(a, saved, n);
}

function emitStrings(a: Asm): void {
  a.ascii("banner", "Cinder monitor on Lattice RV32I.\nType help. Files on the disk: ls and cat.\n");
  a.ascii("title", "CINDER");
  a.ascii("arch_label", "RV32");
  a.ascii("prompt", "> ");
  a.ascii(
    "msg_help",
    "help   list commands\nclear  wipe history\nuname  system name\nfree   ram and sp\nls     list files\ncat    print a file\npeek   read a hex word\necho   print the rest\nrm     delete a file\nhalt   stop the hart\n",
  );
  a.ascii("msg_uname", "Cinder 0.1 rv32 lattice\n");
  a.ascii("msg_ram", "ram ");
  a.ascii("msg_sp", "  sp ");
  a.ascii("msg_space", " ");
  a.ascii("msg_empty", "(empty)\n");
  a.ascii("msg_removed", "removed\n");
  a.ascii("msg_missing", "no such file\n");
  a.ascii("msg_unknown", "not a command\n");
  a.ascii("msg_halt", "halted\n");
  a.ascii("msg_pointer", "pointer ");
  a.ascii("msg_peek_usage", "usage: peek <hex>\n");
  a.ascii("msg_cat_usage", "usage: cat <name>\n");
  a.ascii("msg_rm_usage", "usage: rm <name>\n");
  a.ascii("msg_disk_err", "disk error\n");
  a.ascii("msg_bad_disk", "bad disk\n");
  a.ascii("msg_trunc", "\n[truncated]\n");
  a.ascii("cmd_help", "help");
  a.ascii("cmd_clear", "clear");
  a.ascii("cmd_uname", "uname");
  a.ascii("cmd_free", "free");
  a.ascii("cmd_ls", "ls");
  a.ascii("cmd_cat", "cat");
  a.ascii("cmd_peek", "peek");
  a.ascii("cmd_echo", "echo");
  a.ascii("cmd_rm", "rm");
  a.ascii("cmd_halt", "halt");
}

function emitBss(a: Asm): void {
  for (const name of [
    "fbw",
    "fbh",
    "cols",
    "trows",
    "hrows",
    "row",
    "col",
    "llen",
    "dirty",
    "prev_btn",
    "last_mx",
    "last_my",
    "argp",
    "catlen",
  ]) {
    a.space(name, 4);
  }
  a.space("line", 64);
  a.space("hist", MAX_COLS * MAX_ROWS);
  a.space("secbuf", 512);
  a.space("catbuf", 4096);
}
