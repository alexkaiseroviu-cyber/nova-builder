export type SandboxBackendKind = "local-process" | "docker-oci";

export type SandboxState =
  | "idle"
  | "creating"
  | "starting"
  | "running"
  | "healthy"
  | "unhealthy"
  | "stopping"
  | "stopped"
  | "failed"
  | "unavailable";

export type SandboxNetworkPolicy =
  | "none"
  | "loopback-only"
  | "bridge-restricted";

export interface SandboxResourceLimits {
  /** CPU quota as string (e.g., "1.0", "0.5") */
  cpuLimit: string;
  /** Memory cap in MiB */
  memoryMb: number;
  /** Scratch disk/tmpfs cap in MiB */
  diskMb: number;
  /** Max execution duration in ms before auto-termination */
  maxDurationMs: number;
  /** Max process count inside container */
  pidsLimit: number;
}

export const DEFAULT_SANDBOX_RESOURCE_LIMITS: SandboxResourceLimits = {
  cpuLimit: "1.0",
  memoryMb: 512,
  diskMb: 256,
  maxDurationMs: 300_000,
  pidsLimit: 128,
};

export interface SandboxSecurityPosture {
  backend: SandboxBackendKind;
  isolationLevel: "container-oci" | "local-process-only";
  nonRootUser: boolean;
  dockerSocketMounted: false;
  hostRootMounted: false;
  readOnlyRootFs: boolean;
  networkPolicy: SandboxNetworkPolicy;
  aiCredentialsStripped: boolean;
  capabilitiesDropped: boolean;
  noNewPrivileges: boolean;
  summary: string;
  warnings: string[];
}

export interface SandboxCapabilities {
  dockerAvailable: boolean;
  daemonReachable: boolean;
  dockerVersion: string | null;
  reason: string;
  supportedBackends: SandboxBackendKind[];
  recommendedBackend: SandboxBackendKind;
  maxConcurrentSandboxes: number;
  activeSandboxCount: number;
}

export interface SandboxHealthReport {
  sandboxId: string;
  projectId: string;
  backend: SandboxBackendKind;
  healthy: boolean;
  status: "healthy" | "unhealthy" | "starting" | "stopped" | "unavailable";
  checkedAt: string;
  details: string;
}

export interface SandboxStartRequest {
  projectId: string;
  backend?: SandboxBackendKind;
  mode?: "frontend" | "backend" | "fullstack";
  enablePostgres?: boolean;
  networkPolicy?: SandboxNetworkPolicy;
  resourceLimits?: Partial<SandboxResourceLimits>;
  image?: string;
}

export interface SandboxLogEntry {
  timestamp: string;
  stream: "stdout" | "stderr" | "system";
  message: string;
}

export interface SandboxInstanceSnapshot {
  sandboxId: string;
  projectId: string;
  backend: SandboxBackendKind;
  state: SandboxState;
  containerId: string | null;
  containerName: string | null;
  postgresContainerId: string | null;
  networkName: string | null;
  previewUrl: string | null;
  backendUrl: string | null;
  image: string | null;
  resourceLimits: SandboxResourceLimits;
  securityPosture: SandboxSecurityPosture;
  health: SandboxHealthReport | null;
  createdAt: string;
  updatedAt: string;
  expiresAt: string | null;
  lastError: string | null;
  logs: SandboxLogEntry[];
}

export interface SandboxCleanupReport {
  removedContainers: string[];
  removedNetworks: string[];
  errors: string[];
  checkedAt: string;
}

const VALID_TRANSITIONS: Record<SandboxState, readonly SandboxState[]> = {
  idle: ["creating", "starting", "unavailable", "failed"],
  creating: ["starting", "stopping", "failed", "unavailable"],
  starting: ["running", "healthy", "unhealthy", "stopping", "failed"],
  running: ["healthy", "unhealthy", "stopping", "failed"],
  healthy: ["unhealthy", "running", "stopping", "failed"],
  unhealthy: ["healthy", "running", "stopping", "failed"],
  stopping: ["stopped", "failed"],
  stopped: ["creating", "starting", "idle"],
  failed: ["creating", "starting", "stopping", "stopped", "idle"],
  unavailable: ["idle", "creating"],
};

export function canTransitionSandboxState(
  from: SandboxState,
  to: SandboxState
): boolean {
  if (from === to) return true;
  return VALID_TRANSITIONS[from]?.includes(to) ?? false;
}

export function assertSandboxStateTransition(
  from: SandboxState,
  to: SandboxState
): void {
  if (!canTransitionSandboxState(from, to)) {
    throw new Error(`Invalid sandbox state transition: ${from} -> ${to}`);
  }
}

export function clampSandboxResourceLimits(
  partial?: Partial<SandboxResourceLimits>
): SandboxResourceLimits {
  const cpuParsed = Number.parseFloat(
    partial?.cpuLimit ?? DEFAULT_SANDBOX_RESOURCE_LIMITS.cpuLimit
  );
  const cpuClamped = Number.isFinite(cpuParsed)
    ? Math.max(0.25, Math.min(4.0, cpuParsed))
    : 1.0;

  return {
    cpuLimit: cpuClamped.toFixed(2).replace(/\.00$/, ".0"),
    memoryMb: Math.max(
      128,
      Math.min(
        4096,
        Math.round(partial?.memoryMb ?? DEFAULT_SANDBOX_RESOURCE_LIMITS.memoryMb)
      )
    ),
    diskMb: Math.max(
      64,
      Math.min(
        2048,
        Math.round(partial?.diskMb ?? DEFAULT_SANDBOX_RESOURCE_LIMITS.diskMb)
      )
    ),
    maxDurationMs: Math.max(
      10_000,
      Math.min(
        3_600_000,
        Math.round(
          partial?.maxDurationMs ?? DEFAULT_SANDBOX_RESOURCE_LIMITS.maxDurationMs
        )
      )
    ),
    pidsLimit: Math.max(
      32,
      Math.min(
        512,
        Math.round(partial?.pidsLimit ?? DEFAULT_SANDBOX_RESOURCE_LIMITS.pidsLimit)
      )
    ),
  };
}

export function createLocalProcessSecurityPosture(): SandboxSecurityPosture {
  return {
    backend: "local-process",
    isolationLevel: "local-process-only",
    nonRootUser: false,
    dockerSocketMounted: false,
    hostRootMounted: false,
    readOnlyRootFs: false,
    networkPolicy: "loopback-only",
    aiCredentialsStripped: true,
    capabilitiesDropped: false,
    noNewPrivileges: false,
    summary:
      "Local child-process runtime (scrubbed env, loopback binding, validated project directory). NOT container-isolated.",
    warnings: [
      "Running in local child-process mode; OS/container isolation is NOT active.",
    ],
  };
}

export function createDockerSecurityPosture(
  networkPolicy: SandboxNetworkPolicy
): SandboxSecurityPosture {
  return {
    backend: "docker-oci",
    isolationLevel: "container-oci",
    nonRootUser: true,
    dockerSocketMounted: false,
    hostRootMounted: false,
    readOnlyRootFs: true,
    networkPolicy,
    aiCredentialsStripped: true,
    capabilitiesDropped: true,
    noNewPrivileges: true,
    summary: `Docker/OCI container sandbox (non-root, cap-drop ALL, read-only rootfs, network=${networkPolicy}, no host root or Docker socket mounts).`,
    warnings:
      networkPolicy === "bridge-restricted"
        ? ["Container uses restricted bridge networking; outbound traffic follows host bridge rules."]
        : [],
  };
}
