import { normalizeLatticeProfile, type LatticeProfile } from "./profiles.ts";
import type { SnapMeta } from "./lab.ts";

export type SavedInstance = { id: string; profileId: string };

export type MigratedState = {
  profiles: LatticeProfile[];
  instances: SavedInstance[];
  focusId: string | null;
  snaps: SnapMeta[];
  /** Instance ids that were dropped (non-Lattice or orphaned). Their stored disk, resume and source go too. */
  droppedInstanceIds: string[];
  /** Snapshot ids that belonged to dropped instances. */
  droppedSnapIds: string[];
  /** Names of dropped machines, for the log. */
  droppedNames: string[];
  changed: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSnapMeta(value: unknown): value is SnapMeta {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.instanceId === "string" &&
    typeof value.name === "string" &&
    typeof value.t === "number"
  );
}

/**
 * Keep only Lattice machines from a saved machine list. Machines saved for the
 * removed QEMU, Android and Apple backends, their instances, and their snapshots
 * are dropped. Returns null when the saved value is not a usable machine list.
 */
export function migrateSavedState(meta: unknown, snapsOverride?: unknown): MigratedState | null {
  if (!isRecord(meta) || meta.version !== 1 || !Array.isArray(meta.profiles)) return null;
  let changed = false;

  const profiles: LatticeProfile[] = [];
  const profileIds = new Set<string>();
  const droppedProfileIds = new Set<string>();
  const droppedNames: string[] = [];
  const names = new Set<string>();
  for (const raw of meta.profiles) {
    const profile = normalizeLatticeProfile(raw);
    if (!profile || profileIds.has(profile.id)) {
      changed = true;
      if (isRecord(raw)) {
        if (typeof raw.id === "string") droppedProfileIds.add(raw.id);
        if (typeof raw.name === "string") droppedNames.push(raw.name);
      }
      continue;
    }
    if (JSON.stringify(profile) !== JSON.stringify(raw)) changed = true;
    let name = profile.name;
    if (names.has(name.toLowerCase())) {
      for (let i = 2; ; i++) {
        const candidate = `${profile.name.slice(0, 26)} ${i}`;
        if (!names.has(candidate.toLowerCase())) {
          name = candidate;
          break;
        }
      }
      changed = true;
    }
    names.add(name.toLowerCase());
    profileIds.add(profile.id);
    profiles.push({ ...profile, name });
  }

  const instances: SavedInstance[] = [];
  const instanceIds = new Set<string>();
  const droppedInstanceIds: string[] = [];
  const usedProfiles = new Set<string>();
  const rawInstances = Array.isArray(meta.instances) ? meta.instances : [];
  for (const raw of rawInstances) {
    if (!isRecord(raw) || typeof raw.id !== "string" || typeof raw.profileId !== "string") {
      changed = true;
      continue;
    }
    if (
      !profileIds.has(raw.profileId) ||
      instanceIds.has(raw.id) ||
      usedProfiles.has(raw.profileId)
    ) {
      changed = true;
      droppedInstanceIds.push(raw.id);
      continue;
    }
    instanceIds.add(raw.id);
    usedProfiles.add(raw.profileId);
    instances.push({ id: raw.id, profileId: raw.profileId });
  }

  // Lattice profiles that no instance points at would only reserve a name.
  const keptProfiles = profiles.filter((profile) => usedProfiles.has(profile.id));
  if (keptProfiles.length !== profiles.length) changed = true;

  const rawSnaps = Array.isArray(snapsOverride)
    ? snapsOverride
    : Array.isArray(meta.snaps)
      ? meta.snaps
      : [];
  const snaps: SnapMeta[] = [];
  const droppedSnapIds: string[] = [];
  const snapIds = new Set<string>();
  for (const raw of rawSnaps) {
    if (!isSnapMeta(raw) || snapIds.has(raw.id)) {
      changed = true;
      continue;
    }
    snapIds.add(raw.id);
    if (!instanceIds.has(raw.instanceId)) {
      changed = true;
      droppedSnapIds.push(raw.id);
      continue;
    }
    snaps.push(raw);
  }

  const savedFocus = typeof meta.focusId === "string" ? meta.focusId : null;
  const focusId =
    savedFocus && instanceIds.has(savedFocus) ? savedFocus : (instances[0]?.id ?? null);
  if (focusId !== meta.focusId) changed = true;

  return {
    profiles: keptProfiles,
    instances,
    focusId,
    snaps,
    droppedInstanceIds,
    droppedSnapIds,
    droppedNames,
    changed,
  };
}
