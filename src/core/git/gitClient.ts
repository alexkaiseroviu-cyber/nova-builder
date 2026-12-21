import {
  type GitApiErrorPayload,
  type GitAuthStatus,
  type GitBranch,
  GitClientError,
  type GitCommitCompareResult,
  type GitCommitDetail,
  type GitCommitResult,
  type GitConflictFile,
  type GitDiffResult,
  type GitFileSnapshot,
  type GitHistoryPage,
  type GitImportResult,
  type GitMutationResult,
  type GitRemote,
  type GitRemoteOperationResult,
  type GitStatus,
} from "./contracts";

export class GitClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(baseUrl: string = "", fetchImpl: typeof fetch = fetch) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.fetchImpl = fetchImpl;
  }

  private async request<T>(
    path: string,
    options: {
      method?: "GET" | "POST";
      body?: Record<string, unknown>;
      signal?: AbortSignal;
    } = {}
  ): Promise<T> {
    const method = options.method ?? "POST";
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      headers: method === "POST" ? { "Content-Type": "application/json" } : undefined,
      body: method === "POST" ? JSON.stringify(options.body ?? {}) : undefined,
      signal: options.signal,
    });

    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }

    if (!res.ok) {
      const errObj =
        data && typeof data === "object" && "error" in data
          ? (data as { error?: Partial<GitApiErrorPayload> | string }).error
          : undefined;
      if (errObj && typeof errObj === "object") {
        throw new GitClientError(
          errObj.message || `Git request failed (HTTP ${res.status}).`,
          errObj.category ?? "unknown",
          errObj.statusCode ?? res.status,
          errObj.details
        );
      }
      throw new GitClientError(
        typeof errObj === "string"
          ? errObj
          : `Git request failed (HTTP ${res.status}).`,
        "unknown",
        res.status
      );
    }

    return data as T;
  }

  public async getAuthStatus(signal?: AbortSignal): Promise<GitAuthStatus> {
    return this.request<GitAuthStatus>("/api/git/auth-status", {
      method: "GET",
      signal,
    });
  }

  public async initRepository(
    projectId: string,
    files: readonly GitFileSnapshot[],
    options: { defaultBranch?: string; authorName?: string; authorEmail?: string } = {}
  ): Promise<GitMutationResult> {
    return this.request<GitMutationResult>("/api/git/init", {
      body: { projectId, files, ...options },
    });
  }

  public async getStatus(
    projectId: string,
    files?: readonly GitFileSnapshot[],
    signal?: AbortSignal
  ): Promise<GitStatus> {
    return this.request<GitStatus>("/api/git/status", {
      body: { projectId, files },
      signal,
    });
  }

  public async getDiff(
    projectId: string,
    path: string,
    options: { staged?: boolean; files?: readonly GitFileSnapshot[]; signal?: AbortSignal } = {}
  ): Promise<GitDiffResult> {
    return this.request<GitDiffResult>("/api/git/diff", {
      body: {
        projectId,
        path,
        staged: options.staged ?? false,
        files: options.files,
      },
      signal: options.signal,
    });
  }

  public async stageFiles(
    projectId: string,
    paths: readonly string[],
    files?: readonly GitFileSnapshot[]
  ): Promise<GitMutationResult> {
    return this.request<GitMutationResult>("/api/git/stage", {
      body: { projectId, paths, files },
    });
  }

  public async unstageFiles(
    projectId: string,
    paths: readonly string[],
    files?: readonly GitFileSnapshot[]
  ): Promise<GitMutationResult> {
    return this.request<GitMutationResult>("/api/git/unstage", {
      body: { projectId, paths, files },
    });
  }

  public async stageAll(
    projectId: string,
    files?: readonly GitFileSnapshot[]
  ): Promise<GitMutationResult> {
    return this.request<GitMutationResult>("/api/git/stage-all", {
      body: { projectId, files },
    });
  }

  public async unstageAll(
    projectId: string,
    files?: readonly GitFileSnapshot[]
  ): Promise<GitMutationResult> {
    return this.request<GitMutationResult>("/api/git/unstage-all", {
      body: { projectId, files },
    });
  }

  public async discardChanges(
    projectId: string,
    paths: readonly string[],
    confirmed: boolean,
    files?: readonly GitFileSnapshot[]
  ): Promise<GitMutationResult> {
    return this.request<GitMutationResult>("/api/git/discard", {
      body: { projectId, paths, confirmed, files },
    });
  }

  public async createCommit(
    projectId: string,
    message: string,
    options: {
      authorName?: string;
      authorEmail?: string;
      files?: readonly GitFileSnapshot[];
    } = {}
  ): Promise<GitCommitResult> {
    return this.request<GitCommitResult>("/api/git/commit", {
      body: { projectId, message, ...options },
    });
  }

  public async listBranches(projectId: string): Promise<GitBranch[]> {
    const res = await this.request<{ branches: GitBranch[] }>("/api/git/branches", {
      body: { projectId },
    });
    return res.branches;
  }

  public async createBranch(
    projectId: string,
    name: string,
    options: { startPoint?: string; checkout?: boolean } = {}
  ): Promise<GitMutationResult> {
    return this.request<GitMutationResult>("/api/git/branches/create", {
      body: { projectId, name, ...options },
    });
  }

  public async renameBranch(
    projectId: string,
    oldName: string,
    newName: string
  ): Promise<GitMutationResult> {
    return this.request<GitMutationResult>("/api/git/branches/rename", {
      body: { projectId, oldName, newName },
    });
  }

  public async switchBranch(
    projectId: string,
    name: string,
    options: { force?: boolean; files?: readonly GitFileSnapshot[] } = {}
  ): Promise<GitMutationResult> {
    return this.request<GitMutationResult>("/api/git/branches/switch", {
      body: { projectId, name, ...options },
    });
  }

  public async deleteBranch(
    projectId: string,
    name: string,
    options: { force?: boolean } = {}
  ): Promise<GitMutationResult> {
    return this.request<GitMutationResult>("/api/git/branches/delete", {
      body: { projectId, name, ...options },
    });
  }

  public async getCommitHistory(
    projectId: string,
    options: { limit?: number; skip?: number; branch?: string } = {}
  ): Promise<GitHistoryPage> {
    return this.request<GitHistoryPage>("/api/git/history", {
      body: { projectId, ...options },
    });
  }

  public async getCommitDetail(
    projectId: string,
    sha: string
  ): Promise<GitCommitDetail> {
    return this.request<GitCommitDetail>("/api/git/commit-detail", {
      body: { projectId, sha },
    });
  }

  public async compareCommits(
    projectId: string,
    baseSha: string,
    headSha: string
  ): Promise<GitCommitCompareResult> {
    return this.request<GitCommitCompareResult>("/api/git/compare", {
      body: { projectId, baseSha, headSha },
    });
  }

  public async restoreFileFromCommit(
    projectId: string,
    sha: string,
    path: string
  ): Promise<GitMutationResult> {
    return this.request<GitMutationResult>("/api/git/restore-file", {
      body: { projectId, sha, path },
    });
  }

  public async revertCommit(
    projectId: string,
    sha: string
  ): Promise<GitMutationResult> {
    return this.request<GitMutationResult>("/api/git/revert", {
      body: { projectId, sha },
    });
  }

  public async createBranchFromCommit(
    projectId: string,
    sha: string,
    name: string,
    checkout = true
  ): Promise<GitMutationResult> {
    return this.request<GitMutationResult>("/api/git/branch-from-commit", {
      body: { projectId, sha, name, checkout },
    });
  }

  public async listRemotes(projectId: string): Promise<GitRemote[]> {
    const res = await this.request<{ remotes: GitRemote[] }>("/api/git/remotes", {
      body: { projectId },
    });
    return res.remotes;
  }

  public async addRemote(
    projectId: string,
    name: string,
    url: string
  ): Promise<GitMutationResult> {
    return this.request<GitMutationResult>("/api/git/remotes/add", {
      body: { projectId, name, url },
    });
  }

  public async removeRemote(
    projectId: string,
    name: string
  ): Promise<GitMutationResult> {
    return this.request<GitMutationResult>("/api/git/remotes/remove", {
      body: { projectId, name },
    });
  }

  public async fetchRemote(
    projectId: string,
    remote = "origin",
    signal?: AbortSignal
  ): Promise<GitRemoteOperationResult> {
    return this.request<GitRemoteOperationResult>("/api/git/fetch", {
      body: { projectId, remote },
      signal,
    });
  }

  public async pullRemote(
    projectId: string,
    remote = "origin",
    branch?: string,
    signal?: AbortSignal
  ): Promise<GitRemoteOperationResult> {
    return this.request<GitRemoteOperationResult>("/api/git/pull", {
      body: { projectId, remote, branch },
      signal,
    });
  }

  public async pushRemote(
    projectId: string,
    remote = "origin",
    branch?: string,
    options: { setUpstream?: boolean; signal?: AbortSignal } = {}
  ): Promise<GitRemoteOperationResult> {
    return this.request<GitRemoteOperationResult>("/api/git/push", {
      body: {
        projectId,
        remote,
        branch,
        setUpstream: options.setUpstream,
      },
      signal: options.signal,
    });
  }

  public async getConflicts(projectId: string): Promise<GitConflictFile[]> {
    const res = await this.request<{ conflicts: GitConflictFile[] }>(
      "/api/git/conflicts",
      { body: { projectId } }
    );
    return res.conflicts;
  }

  public async resolveConflict(
    projectId: string,
    path: string,
    content: string
  ): Promise<GitMutationResult> {
    return this.request<GitMutationResult>("/api/git/conflicts/resolve", {
      body: { projectId, path, content },
    });
  }

  public async abortMerge(projectId: string): Promise<GitMutationResult> {
    return this.request<GitMutationResult>("/api/git/merge/abort", {
      body: { projectId },
    });
  }

  public async completeMerge(
    projectId: string,
    message: string,
    confirmed: boolean
  ): Promise<GitMutationResult> {
    return this.request<GitMutationResult>("/api/git/merge/complete", {
      body: { projectId, message, confirmed },
    });
  }

  public async importFromLocalPath(
    projectId: string,
    localPath: string,
    projectName?: string
  ): Promise<GitImportResult> {
    return this.request<GitImportResult>("/api/git/import/local", {
      body: { projectId, localPath, projectName },
    });
  }

  public async importFromZip(
    projectId: string,
    zipBase64: string,
    projectName?: string
  ): Promise<GitImportResult> {
    return this.request<GitImportResult>("/api/git/import/zip", {
      body: { projectId, zipBase64, projectName },
    });
  }

  public async importFromRemote(
    projectId: string,
    remoteUrl: string,
    options: {
      projectName?: string;
      branch?: string;
      depth?: number;
      signal?: AbortSignal;
    } = {}
  ): Promise<GitImportResult> {
    return this.request<GitImportResult>("/api/git/import/remote", {
      body: {
        projectId,
        remoteUrl,
        projectName: options.projectName,
        branch: options.branch,
        depth: options.depth,
      },
      signal: options.signal,
    });
  }
}
