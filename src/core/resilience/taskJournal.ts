export type OperationalTaskKind =
  | "ai-generation"
  | "file-operation"
  | "git-operation"
  | "deployment"
  | "sandbox-lifecycle"
  | "migration"
  | "verification";

export interface ActiveTaskEntry {
  taskId: string;
  kind: OperationalTaskKind;
  projectId: string;
  label: string;
  startedAt: string;
  sessionId: string;
}

export interface DraftBufferEntry {
  projectId: string;
  filePath: string;
  content: string;
  savedAt: string;
}

export type OperationalFailureCategory =
  | "runtime_crash"
  | "sandbox_unavailable"
  | "storage_corruption"
  | "provider_timeout"
  | "network_disconnect"
  | "git_failure"
  | "deployment_failure"
  | "migration_failure"
  | "unknown";

export interface OperationalRecoveryPlan {
  category: OperationalFailureCategory;
  retryable: boolean;
  preservesUserData: boolean;
  title: string;
  summary: string;
  actions: string[];
}

const TASKS_STORAGE_KEY = "nova-builder:active-tasks:v1";
const DRAFTS_STORAGE_KEY = "nova-builder:draft-buffers:v1";

const CURRENT_SESSION_ID = `sess-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

function getSafeStorage(storage?: Storage | null): Storage | null {
  if (storage !== undefined) return storage;
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function readJsonArray<T>(key: string, storage?: Storage | null): T[] {
  const store = getSafeStorage(storage);
  if (!store) return [];
  try {
    const raw = store.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    // Corrupted journal should never crash the app
    try {
      store.removeItem(key);
    } catch {
      // ignore
    }
    return [];
  }
}

function writeJsonArray<T>(key: string, items: T[], storage?: Storage | null): boolean {
  const store = getSafeStorage(storage);
  if (!store) return false;
  try {
    store.setItem(key, JSON.stringify(items));
    return true;
  } catch {
    return false;
  }
}

export function getCurrentSessionId(): string {
  return CURRENT_SESSION_ID;
}

export function recordActiveTask(
  input: {
    taskId: string;
    kind: OperationalTaskKind;
    projectId: string;
    label: string;
    sessionId?: string;
  },
  storage?: Storage | null
): ActiveTaskEntry {
  const entry: ActiveTaskEntry = {
    taskId: input.taskId,
    kind: input.kind,
    projectId: input.projectId,
    label: input.label,
    startedAt: new Date().toISOString(),
    sessionId: input.sessionId ?? CURRENT_SESSION_ID,
  };
  const existing = readJsonArray<ActiveTaskEntry>(TASKS_STORAGE_KEY, storage).filter(
    (t) => t.taskId !== entry.taskId
  );
  existing.push(entry);
  writeJsonArray(TASKS_STORAGE_KEY, existing.slice(-30), storage);
  return entry;
}

export function completeActiveTask(
  taskId: string,
  storage?: Storage | null
): void {
  const remaining = readJsonArray<ActiveTaskEntry>(TASKS_STORAGE_KEY, storage).filter(
    (t) => t.taskId !== taskId
  );
  writeJsonArray(TASKS_STORAGE_KEY, remaining, storage);
}

/**
 * Returns tasks recorded by a previous browser session (e.g. interrupted by reload/crash).
 */
export function getInterruptedTasks(
  projectId?: string,
  currentSessionId: string = CURRENT_SESSION_ID,
  storage?: Storage | null
): ActiveTaskEntry[] {
  const all = readJsonArray<ActiveTaskEntry>(TASKS_STORAGE_KEY, storage);
  return all.filter(
    (t) =>
      t.sessionId !== currentSessionId &&
      (!projectId || t.projectId === projectId)
  );
}

export function dismissInterruptedTask(
  taskId: string,
  storage?: Storage | null
): void {
  completeActiveTask(taskId, storage);
}

export function saveDraftBuffer(
  projectId: string,
  filePath: string,
  content: string,
  storage?: Storage | null
): boolean {
  const drafts = readJsonArray<DraftBufferEntry>(DRAFTS_STORAGE_KEY, storage).filter(
    (d) => !(d.projectId === projectId && d.filePath === filePath)
  );
  drafts.push({
    projectId,
    filePath,
    content,
    savedAt: new Date().toISOString(),
  });
  return writeJsonArray(DRAFTS_STORAGE_KEY, drafts.slice(-20), storage);
}

export function listDraftBuffers(
  projectId: string,
  storage?: Storage | null
): DraftBufferEntry[] {
  return readJsonArray<DraftBufferEntry>(DRAFTS_STORAGE_KEY, storage).filter(
    (d) => d.projectId === projectId
  );
}

export function clearDraftBuffer(
  projectId: string,
  filePath: string,
  storage?: Storage | null
): void {
  const drafts = readJsonArray<DraftBufferEntry>(DRAFTS_STORAGE_KEY, storage).filter(
    (d) => !(d.projectId === projectId && d.filePath === filePath)
  );
  writeJsonArray(DRAFTS_STORAGE_KEY, drafts, storage);
}

export function classifyOperationalFailure(
  error: unknown,
  context?: OperationalTaskKind | "storage" | "runtime"
): OperationalRecoveryPlan {
  const message =
    error instanceof Error ? error.message : typeof error === "string" ? error : "Unexpected error";
  const lower = message.toLowerCase();

  if (lower.includes("docker") || lower.includes("daemon") || lower.includes("sandbox unavailable")) {
    return {
      category: "sandbox_unavailable",
      retryable: true,
      preservesUserData: true,
      title: "Container Sandbox Unavailable",
      summary: message,
      actions: [
        "Switch runtime backend to Local Process mode to continue working immediately.",
        "Or start the local Docker daemon and re-check sandbox capabilities.",
      ],
    };
  }

  if (lower.includes("timeout") || lower.includes("timed out") || lower.includes("aborted") || lower.includes("504")) {
    return {
      category: "provider_timeout",
      retryable: true,
      preservesUserData: true,
      title: "Operation Timed Out",
      summary: message,
      actions: [
        "Retry the operation; existing project files and snapshots were not discarded.",
        "If using a remote AI or deploy provider, increase timeout or narrow prompt context.",
      ],
    };
  }

  if (lower.includes("failed to fetch") || lower.includes("network") || lower.includes("econnrefused") || lower.includes("offline")) {
    return {
      category: "network_disconnect",
      retryable: true,
      preservesUserData: true,
      title: "Network or Gateway Unreachable",
      summary: message,
      actions: [
        "Verify the local NOVA gateway is running (npm run dev:gateway or npm run dev:all).",
        "Your local IndexedDB project state and draft buffers remain intact.",
      ],
    };
  }

  if (context === "migration" || lower.includes("migration") || lower.includes("sqlite") || lower.includes("postgres")) {
    return {
      category: "migration_failure",
      retryable: true,
      preservesUserData: true,
      title: "Database Migration Failed",
      summary: message,
      actions: [
        "Review the SQL migration file and preview pending changes before re-applying.",
        "Failed SQLite/PostgreSQL migrations roll back their transaction without deleting source files.",
      ],
    };
  }

  if (context === "git-operation" || lower.includes("git") || lower.includes("merge conflict")) {
    return {
      category: "git_failure",
      retryable: true,
      preservesUserData: true,
      title: "Git Operation Needs Attention",
      summary: message,
      actions: [
        "Check the Git panel for unstaged changes or merge conflicts.",
        "Resolve conflicts in the 3-way resolver or abort the operation safely.",
      ],
    };
  }

  if (context === "deployment") {
    return {
      category: "deployment_failure",
      retryable: true,
      preservesUserData: true,
      title: "Deployment Failed",
      summary: message,
      actions: [
        "Inspect deployment logs and connector credentials on the gateway.",
        "Roll back to a previous verified deployment version if production was impacted.",
      ],
    };
  }

  if (context === "storage" || lower.includes("indexeddb") || lower.includes("corrupt")) {
    return {
      category: "storage_corruption",
      retryable: false,
      preservesUserData: true,
      title: "Local Storage Recovery Triggered",
      summary: message,
      actions: [
        "Corrupted fields were repaired with safe defaults while preserving recoverable files.",
        "Export a portable ZIP backup from the Build tab to keep an offline copy.",
      ],
    };
  }

  if (context === "runtime" || lower.includes("crashed") || lower.includes("exit code")) {
    return {
      category: "runtime_crash",
      retryable: true,
      preservesUserData: true,
      title: "Runtime Process Crashed",
      summary: message,
      actions: [
        "Inspect the Diagnostics & Console panel or open the Debug tab for root-cause analysis.",
        "Restart the runtime after fixing the error; all source files are preserved.",
      ],
    };
  }

  return {
    category: "unknown",
    retryable: true,
    preservesUserData: true,
    title: "Recoverable Operational Error",
    summary: message,
    actions: [
      "Review the error details and retry when ready; your project files are preserved.",
    ],
  };
}
