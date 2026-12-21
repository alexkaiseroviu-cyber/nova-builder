export type GitErrorCategory =
  | "auth"
  | "conflict"
  | "dirty-tree"
  | "invalid-ref"
  | "not-a-repo"
  | "network"
  | "security"
  | "unknown";

export type GitFileStatusCode = "M" | "A" | "D" | "R" | "C" | "U" | "?";

export interface GitFileChange {
  path: string;
  originalPath?: string;
  indexStatus: string;
  workTreeStatus: string;
  code: GitFileStatusCode;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  conflicted: boolean;
}

export interface GitLastCommit {
  sha: string;
  shortSha: string;
  subject: string;
  authorName: string;
  authorEmail: string;
  committedAt: string;
}

export interface GitStatus {
  initialized: boolean;
  repoPath?: string;
  branch: string;
  detachedHead: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
  mergeInProgress: boolean;
  clean: boolean;
  staged: GitFileChange[];
  unstaged: GitFileChange[];
  untracked: GitFileChange[];
  conflicted: GitFileChange[];
  lastCommit: GitLastCommit | null;
  truncated?: boolean;
}

export interface GitBranch {
  name: string;
  current: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
  lastCommitSha: string;
  lastCommitSubject: string;
}

export interface GitCommitSummary {
  sha: string;
  shortSha: string;
  subject: string;
  body: string;
  authorName: string;
  authorEmail: string;
  committedAt: string;
  parents: string[];
}

export interface GitCommitFileStat {
  path: string;
  status: string;
  additions: number;
  deletions: number;
}

export interface GitCommitDetail extends GitCommitSummary {
  files: GitCommitFileStat[];
  patch: string;
  truncated: boolean;
}

export interface GitDiffHunk {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
}

export interface GitDiffResult {
  path: string;
  staged: boolean;
  binary: boolean;
  truncated: boolean;
  oldContent: string | null;
  newContent: string | null;
  patch: string;
  hunks: GitDiffHunk[];
}

export interface GitCommitCompareResult {
  baseSha: string;
  headSha: string;
  files: GitCommitFileStat[];
  patch: string;
  truncated: boolean;
}

export interface GitRemote {
  name: string;
  fetchUrl: string;
  pushUrl: string;
}

export interface GitConflictFile {
  path: string;
  baseContent: string | null;
  currentContent: string | null;
  incomingContent: string | null;
  workingContent: string;
  hasConflictMarkers: boolean;
  markerCount: number;
}

export interface GitFileSnapshot {
  path: string;
  content: string;
}

export interface GitOperationProgress {
  operation: string;
  stage: "idle" | "running" | "succeeded" | "failed" | "cancelled";
  message: string;
}

export interface GitApiErrorPayload {
  category: GitErrorCategory;
  message: string;
  statusCode: number;
  details?: string;
}

export interface GitMutationResult {
  status: GitStatus;
  files?: GitFileSnapshot[];
  message: string;
  warnings?: string[];
}

export interface GitCommitResult {
  commit: GitCommitSummary;
  changedFiles: string[];
  status: GitStatus;
  message: string;
}

export interface GitRemoteOperationResult {
  operation: "fetch" | "pull" | "push";
  remote: string;
  branch: string;
  success: boolean;
  status: GitStatus;
  files?: GitFileSnapshot[];
  summary: string;
  diverged?: boolean;
  conflicted?: boolean;
  warnings?: string[];
}

export interface GitExcludedFileEntry {
  path: string;
  reason: string;
}

export interface GitImportResult {
  projectId: string;
  projectName: string;
  sourceType: "local-path" | "zip" | "remote-https";
  hasGitHistory: boolean;
  branch: string;
  detectedRuntime: string;
  detectedFramework: string;
  files: GitFileSnapshot[];
  excludedFiles: GitExcludedFileEntry[];
  warnings: string[];
  truncated: boolean;
  status: GitStatus;
}

export interface GitHistoryPage {
  commits: GitCommitSummary[];
  hasMore: boolean;
  limit: number;
  skip: number;
}

export interface GitAuthStatus {
  hasServerGitToken: boolean;
  tokenSource: "GITHUB_TOKEN" | "GIT_TOKEN" | null;
}

export class GitClientError extends Error {
  public readonly category: GitErrorCategory;
  public readonly statusCode: number;
  public readonly details?: string;

  constructor(
    message: string,
    category: GitErrorCategory = "unknown",
    statusCode = 500,
    details?: string
  ) {
    super(message);
    this.name = "GitClientError";
    this.category = category;
    this.statusCode = statusCode;
    this.details = details;
  }
}
