import type { FileChangeAction, FileChangeOperation } from "../generation/models";
import type { ProjectFile } from "../projects/models";

export interface FileTreeFileNode {
  kind: "file";
  name: string;
  path: string;
  language: string;
  pendingAction?: FileChangeAction;
  isVirtualPending?: boolean;
}

export interface FileTreeFolderNode {
  kind: "folder";
  name: string;
  path: string;
  children: FileTreeNode[];
  pendingCount: number;
}

export type FileTreeNode = FileTreeFolderNode | FileTreeFileNode;

interface MutableFolder {
  name: string;
  path: string;
  folders: Map<string, MutableFolder>;
  files: Map<string, FileTreeFileNode>;
}

function createMutableFolder(name: string, path: string): MutableFolder {
  return {
    name,
    path,
    folders: new Map(),
    files: new Map(),
  };
}

function insertFile(root: MutableFolder, fileNode: FileTreeFileNode): void {
  const segments = fileNode.path.split("/");
  let current = root;
  for (let i = 0; i < segments.length - 1; i += 1) {
    const seg = segments[i];
    if (!seg) continue;
    const folderPath = current.path ? `${current.path}/${seg}` : seg;
    let next = current.folders.get(seg);
    if (!next) {
      next = createMutableFolder(seg, folderPath);
      current.folders.set(seg, next);
    }
    current = next;
  }
  current.files.set(fileNode.name, fileNode);
}

function finalizeFolder(folder: MutableFolder): {
  children: FileTreeNode[];
  pendingCount: number;
} {
  const folderNodes: FileTreeFolderNode[] = [];
  let pendingCount = 0;

  const sortedFolders = Array.from(folder.folders.values()).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  for (const sub of sortedFolders) {
    const finalized = finalizeFolder(sub);
    pendingCount += finalized.pendingCount;
    folderNodes.push({
      kind: "folder",
      name: sub.name,
      path: sub.path,
      children: finalized.children,
      pendingCount: finalized.pendingCount,
    });
  }

  const sortedFiles = Array.from(folder.files.values()).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  for (const file of sortedFiles) {
    if (file.pendingAction) {
      pendingCount += 1;
    }
  }

  return {
    children: [...folderNodes, ...sortedFiles],
    pendingCount,
  };
}

export function buildFileTree(
  files: readonly ProjectFile[],
  pendingOperations: readonly FileChangeOperation[] = []
): FileTreeNode[] {
  const root = createMutableFolder("", "");
  const pendingByPath = new Map<string, FileChangeOperation>(
    pendingOperations.map((op) => [op.path, op])
  );
  const existingPaths = new Set<string>();

  for (const file of files) {
    existingPaths.add(file.path);
    const segments = file.path.split("/");
    const name = segments[segments.length - 1] ?? file.path;
    const pending = pendingByPath.get(file.path);
    insertFile(root, {
      kind: "file",
      name,
      path: file.path,
      language: file.language,
      pendingAction: pending?.action,
      isVirtualPending: false,
    });
  }

  // Include staged "create" operations as virtual nodes so the tree shows "+" badges
  for (const op of pendingOperations) {
    if (op.action === "create" && !existingPaths.has(op.path)) {
      const segments = op.path.split("/");
      const name = segments[segments.length - 1] ?? op.path;
      insertFile(root, {
        kind: "file",
        name,
        path: op.path,
        language: "plaintext",
        pendingAction: "create",
        isVirtualPending: true,
      });
    }
  }

  return finalizeFolder(root).children;
}

export function collectAllFolderPaths(nodes: readonly FileTreeNode[]): string[] {
  const paths: string[] = [];
  for (const node of nodes) {
    if (node.kind === "folder") {
      paths.push(node.path);
      paths.push(...collectAllFolderPaths(node.children));
    }
  }
  return paths;
}
