import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { GitConflictResolver } from "../components/git/GitConflictResolver";
import { GitPanel } from "../components/git/GitPanel";
import { ImportRepoModal } from "../components/git/ImportRepoModal";
import type { GitClient } from "../core/git/gitClient";
import type { GitStatus } from "../core/git/contracts";

function makeMockGitClient(overrides: Partial<GitClient> = {}): GitClient {
  const uninitStatus: GitStatus = {
    initialized: false,
    branch: "",
    detachedHead: false,
    upstream: null,
    ahead: 0,
    behind: 0,
    mergeInProgress: false,
    clean: true,
    staged: [],
    unstaged: [],
    untracked: [],
    conflicted: [],
    lastCommit: null,
  };

  return {
    getAuthStatus: vi.fn().mockResolvedValue({
      hasServerGitToken: false,
      tokenSource: null,
    }),
    getStatus: vi.fn().mockResolvedValue(uninitStatus),
    initRepository: vi.fn().mockResolvedValue({
      status: { ...uninitStatus, initialized: true, branch: "main" },
      files: [{ path: ".gitignore", content: "node_modules/\n" }],
      message: "Initialized Git repository on branch \"main\".",
    }),
    listBranches: vi.fn().mockResolvedValue([
      {
        name: "main",
        current: true,
        upstream: null,
        ahead: 0,
        behind: 0,
        lastCommitSha: "abc1234",
        lastCommitSubject: "Init",
      },
      {
        name: "feat/ui",
        current: false,
        upstream: null,
        ahead: 0,
        behind: 0,
        lastCommitSha: "def5678",
        lastCommitSubject: "UI",
      },
    ]),
    getCommitHistory: vi.fn().mockResolvedValue({
      commits: [
        {
          sha: "abc1234567890abcdef1234567890abcdef12345",
          shortSha: "abc1234",
          subject: "Initial commit",
          body: "",
          authorName: "Alex",
          authorEmail: "alex@example.com",
          committedAt: "2026-12-20T12:00:00Z",
          parents: [],
        },
      ],
      hasMore: false,
      limit: 25,
      skip: 0,
    }),
    listRemotes: vi.fn().mockResolvedValue([]),
    getConflicts: vi.fn().mockResolvedValue([]),
    stageFiles: vi.fn().mockResolvedValue({
      status: { ...uninitStatus, initialized: true, branch: "main" },
      message: "Staged 1 file.",
    }),
    createCommit: vi.fn().mockResolvedValue({
      commit: {
        sha: "1111111111111111111111111111111111111111",
        shortSha: "1111111",
        subject: "Test commit",
        body: "",
        authorName: "Alex",
        authorEmail: "alex@example.com",
        committedAt: "2026-12-20T12:05:00Z",
        parents: [],
      },
      changedFiles: ["src/App.tsx"],
      status: { ...uninitStatus, initialized: true, branch: "main" },
      message: "Committed 1111111: Test commit",
    }),
    switchBranch: vi.fn().mockResolvedValue({
      status: { ...uninitStatus, initialized: true, branch: "feat/ui" },
      files: [{ path: "src/App.tsx", content: "// feat/ui" }],
      message: "Switched to branch \"feat/ui\".",
    }),
    importFromRemote: vi.fn().mockResolvedValue({
      projectId: "proj-imp-1",
      projectName: "Imported Repo",
      sourceType: "remote-https",
      hasGitHistory: true,
      branch: "main",
      detectedRuntime: "vite-react",
      detectedFramework: "React + Vite",
      files: [{ path: "src/App.tsx", content: "export default function App() { return null; }" }],
      excludedFiles: [],
      warnings: [],
      truncated: false,
      status: { ...uninitStatus, initialized: true, branch: "main" },
    }),
    ...overrides,
  } as unknown as GitClient;
}

describe("Phase 9 — Git UI Components", () => {
  it("renders uninitialized state and initializes a repository on click", async () => {
    const client = makeMockGitClient();
    const onSynced = vi.fn().mockResolvedValue(undefined);

    render(
      <GitPanel
        projectId="proj-1"
        savedFiles={[{ path: "src/App.tsx", content: "export {};" }]}
        unsavedPaths={[]}
        runtimeRunning={false}
        gitClient={client}
        onWorkingTreeSynced={onSynced}
        onInspectDiff={vi.fn()}
      />
    );

    const initButton = await screen.findByRole("button", {
      name: /Initialize Git Repository/i,
    });
    fireEvent.click(initButton);

    await waitFor(() => {
      expect(client.initRepository).toHaveBeenCalledWith("proj-1", [
        { path: "src/App.tsx", content: "export {};" },
      ]);
      expect(onSynced).toHaveBeenCalled();
    });
  });

  it("warns about unsaved CodeMirror buffers, validates commit button, and warns before dirty branch switch", async () => {
    const activeStatus: GitStatus = {
      initialized: true,
      branch: "main",
      detachedHead: false,
      upstream: null,
      ahead: 0,
      behind: 0,
      mergeInProgress: false,
      clean: false,
      staged: [
        {
          path: "src/App.tsx",
          indexStatus: "M",
          workTreeStatus: ".",
          code: "M",
          staged: true,
          unstaged: false,
          untracked: false,
          conflicted: false,
        },
      ],
      unstaged: [],
      untracked: [],
      conflicted: [],
      lastCommit: null,
    };

    const client = makeMockGitClient({
      getStatus: vi.fn().mockResolvedValue(activeStatus),
    });

    render(
      <GitPanel
        projectId="proj-2"
        savedFiles={[{ path: "src/App.tsx", content: "export {};" }]}
        unsavedPaths={["src/App.tsx"]}
        runtimeRunning={true}
        gitClient={client}
        onWorkingTreeSynced={vi.fn().mockResolvedValue(undefined)}
        onInspectDiff={vi.fn()}
      />
    );

    // Unsaved editor buffer warning shown
    expect(await screen.findByTestId("git-unsaved-warning")).toHaveTextContent(
      /1 unsaved editor buffer/i
    );

    // Commit button disabled while message is empty, enabled once message entered
    const commitBtn = screen.getByRole("button", { name: /Commit Staged/i });
    expect(commitBtn).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/Commit message/i), {
      target: { value: "Update App" },
    });
    expect(commitBtn).not.toBeDisabled();

    // Switching branch while dirty/unsaved prompts confirmation instead of silent switch
    fireEvent.change(screen.getByLabelText(/Current Git branch/i), {
      target: { value: "feat/ui" },
    });
    expect(
      await screen.findByText(/Confirm Branch Switch to "feat\/ui"/i)
    ).toBeInTheDocument();
    expect(client.switchBranch).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole("button", { name: /Force Switch Branch/i })
    );
    await waitFor(() => {
      expect(client.switchBranch).toHaveBeenCalledWith("proj-2", "feat/ui", {
        force: true,
        files: [{ path: "src/App.tsx", content: "export {};" }],
      });
    });
  });

  it("blocks marking a merge conflict resolved while conflict markers remain and allows accepting incoming", async () => {
    const onResolve = vi.fn().mockResolvedValue(undefined);

    render(
      <GitConflictResolver
        conflicts={[
          {
            path: "config.ts",
            baseContent: "base",
            currentContent: "ours",
            incomingContent: "theirs",
            workingContent: "<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> main",
            hasConflictMarkers: true,
            markerCount: 3,
          },
        ]}
        mergeInProgress={true}
        busy={false}
        onResolveFile={onResolve}
        onAbortMerge={vi.fn().mockResolvedValue(undefined)}
        onCompleteMerge={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const resolveBtn = screen.getByRole("button", {
      name: /Mark Resolved & Stage/i,
    });
    expect(resolveBtn).toBeDisabled();

    // Accept incoming clears conflict markers and enables resolve
    fireEvent.click(screen.getByRole("button", { name: /Accept Incoming/i }));
    expect(resolveBtn).not.toBeDisabled();

    fireEvent.click(resolveBtn);
    await waitFor(() => {
      expect(onResolve).toHaveBeenCalledWith("config.ts", "theirs");
    });
  });

  it("imports a remote repository via ImportRepoModal", async () => {
    const client = makeMockGitClient();
    const onImported = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();

    render(
      <ImportRepoModal
        open={true}
        gitClient={client}
        onClose={onClose}
        onImported={onImported}
      />
    );

    fireEvent.change(screen.getByLabelText(/HTTPS Repository URL/i), {
      target: { value: "https://github.com/example/demo.git" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: /Import Repository/i })
    );

    await waitFor(() => {
      expect(client.importFromRemote).toHaveBeenCalled();
      expect(onImported).toHaveBeenCalled();
      expect(onClose).toHaveBeenCalled();
    });
  });
});
