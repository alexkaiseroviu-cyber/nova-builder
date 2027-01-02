/** Flat directory disk. Sector 0 is the catalog; file bytes follow, sector-aligned. */

export const SECTOR = 512;
export const ENTRY_STRIDE = 40;
export const DIR_BASE = 16;
export const MAGIC = 0x314b5344;
export const MAX_FILES = 12;
export const NAME_MAX = 27;

export type DiskFile = { name: string; data: Uint8Array };

export function sanitizeName(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? "";
  return base
    .replace(/[^\x20-\x7e]/g, "")
    .trim()
    .slice(0, NAME_MAX);
}

export function packDisk(files: DiskFile[], sizeBytes: number): Uint8Array {
  if (sizeBytes < SECTOR * 2 || sizeBytes % SECTOR !== 0) {
    throw new Error("Disk size must be a multiple of 512 and at least 1024 bytes");
  }
  if (files.length > MAX_FILES) {
    throw new Error(`At most ${MAX_FILES} files fit in the directory`);
  }
  const disk = new Uint8Array(sizeBytes);
  const view = new DataView(disk.buffer);
  view.setUint32(0, MAGIC, true);
  view.setUint32(4, files.length, true);
  let lba = 1;
  for (let i = 0; i < files.length; i++) {
    const file = files[i]!;
    const name = sanitizeName(file.name);
    if (!name) throw new Error("File name is empty");
    const off = DIR_BASE + i * ENTRY_STRIDE;
    for (let c = 0; c < name.length; c++) disk[off + c] = name.charCodeAt(c);
    const words = Math.max(1, Math.ceil(file.data.length / SECTOR));
    if ((lba + words) * SECTOR > sizeBytes) {
      throw new Error("That file does not fit on the disk");
    }
    view.setUint32(off + 28, lba, true);
    view.setUint32(off + 32, file.data.length, true);
    disk.set(file.data, lba * SECTOR);
    lba += words;
  }
  return disk;
}

export function listDisk(disk: Uint8Array): DiskFile[] {
  if (disk.byteLength < SECTOR) return [];
  const view = new DataView(disk.buffer, disk.byteOffset, disk.byteLength);
  if (view.getUint32(0, true) !== MAGIC) return [];
  const count = Math.min(view.getUint32(4, true), MAX_FILES);
  const out: DiskFile[] = [];
  for (let i = 0; i < count; i++) {
    const off = DIR_BASE + i * ENTRY_STRIDE;
    let name = "";
    for (let c = 0; c < NAME_MAX; c++) {
      const b = disk[off + c] ?? 0;
      if (b === 0) break;
      name += String.fromCharCode(b);
    }
    const lba = view.getUint32(off + 28, true);
    const size = view.getUint32(off + 32, true);
    const start = lba * SECTOR;
    const end = Math.min(disk.byteLength, start + size);
    const data =
      start >= disk.byteLength ? new Uint8Array() : disk.slice(start, Math.max(start, end));
    out.push({ name, data });
  }
  return out;
}

export function upsertFile(disk: Uint8Array, name: string, data: Uint8Array): void {
  const clean = sanitizeName(name);
  if (!clean) throw new Error("File name is empty");
  const files = listDisk(disk).filter((file) => file.name !== clean);
  files.push({ name: clean, data });
  disk.set(packDisk(files, disk.byteLength));
}

export function removeFile(disk: Uint8Array, name: string): boolean {
  const files = listDisk(disk);
  const next = files.filter((file) => file.name !== name);
  if (next.length === files.length) return false;
  disk.set(packDisk(next, disk.byteLength));
  return true;
}

const text = (value: string) => new TextEncoder().encode(value);

export function seedDisk(sizeBytes: number): Uint8Array {
  return packDisk(
    [
      {
        name: "README.TXT",
        data: text(
          "Lattice disk.\nDrop a file on the display, or use Copy file, to add it.\nCommands live in help.\n",
        ),
      },
      {
        name: "NOTES.TXT",
        data: text(
          "Cinder is a bare-metal RV32I monitor.\nThe display is a blitter. Sector 0 is the directory.\nWrite your own program in Source and press Run.\n",
        ),
      },
    ],
    sizeBytes,
  );
}

const OLD_NOTES = text(
  "Cinder is a bare-metal RV32I monitor.\nThe display is a blitter. Sector 0 is the directory.\nQEMU, Android, and Apple engines do not boot inside this page.\n",
);
const NEW_NOTES = text(
  "Cinder is a bare-metal RV32I monitor.\nThe display is a blitter. Sector 0 is the directory.\nWrite your own program in Source and press Run.\n",
);

/**
 * Rewrites the stock NOTES.TXT of disks saved by earlier versions, which mentioned
 * engines that no longer exist. Returns true when the disk changed. A NOTES.TXT the
 * user edited is left alone.
 */
export function refreshStockNotes(disk: Uint8Array): boolean {
  let files: DiskFile[];
  try {
    files = listDisk(disk);
  } catch {
    return false;
  }
  const notes = files.find((file) => file.name === "NOTES.TXT");
  if (!notes || notes.data.byteLength !== OLD_NOTES.byteLength) return false;
  for (let i = 0; i < OLD_NOTES.byteLength; i++) {
    if (notes.data[i] !== OLD_NOTES[i]) return false;
  }
  try {
    upsertFile(disk, "NOTES.TXT", NEW_NOTES);
  } catch {
    return false;
  }
  return true;
}
