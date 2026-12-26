import { includedByCone, isSparse, sparseFolders } from "./actions";
import { actionEnvironment, readEnvironment, readGit, type Repo } from "./git";
import { readBlobs } from "./locations";
import { findNode } from "./selection";
import { annexSize, TreeNode } from "./tree";

export type Change = "new" | "changed" | "deleted";

/** One file which differs on the server. */
export class IncomingFile {
  change: Change;
  mode: string;
  sha: string;
  annexed = false;
  /** True when the sparse checkout includes the path, so that a pull would change the work tree. */
  included = false;
  /** Null when the size cannot be known without downloading the file. */
  bytes: number | null = null;

  constructor(change: Change, mode: string, sha: string) {
    this.change = change;
    this.mode = mode;
    this.sha = sha;
  }
}

/**
 * Fill in the size and the storage of the new files. The size of an annexed file is part of its
 * link. The size of a plain git file is only known when its content happens to be stored locally.
 */
export function describeNewFiles(repo: Repo, files: IncomingFile[]): void {
  if (files.length === 0) return;
  const input = Buffer.from(files.map(shaOfIncoming).join("\n") + "\n");
  const headers = readGit(repo, ["cat-file", "--batch-check"], input).toString("utf8").split("\n");
  const small = new Set<string>();
  for (let index = 0; index < files.length; index++) {
    const [sha, type, size] = headers[index]!.split(" ");
    if (type !== "blob") continue;
    files[index]!.bytes = Number(size);
    if (Number(size) < 32768) small.add(sha!);
  }
  const blobs = readBlobs(repo, small);
  for (const file of files) {
    const size = annexSize(blobs.get(file.sha) ?? "");
    if (size === null) continue;
    file.annexed = true;
    file.bytes = size;
  }
}

export function shaOfIncoming(file: IncomingFile): string {
  return file.sha;
}

/**
 * Return the changes of the server which are not merged yet, as of the last fetch. Only the trees
 * are compared, so that nothing needs to be downloaded.
 */
export function incomingChanges(repo: Repo): Map<string, IncomingFile> {
  const changes = new Map<string, IncomingFile>();
  const args = ["git", "diff", "--raw", "--no-abbrev", "--no-renames", "-z", "HEAD...@{upstream}"];
  const result = Bun.spawnSync(args, { cwd: repo.workTree, env: readEnvironment(repo), stdout: "pipe", stderr: "ignore" });
  if (result.exitCode !== 0) return changes;
  // Each change is made of two fields, ":OLDMODE NEWMODE OLDSHA NEWSHA STATUS" and then the path.
  const fields = result.stdout.toString("utf8").split("\0");
  const added: IncomingFile[] = [];
  // Without a sparse checkout, a pull changes every file.
  const folders = isSparse(repo) ? sparseFolders(repo) : null;
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const [, mode, , sha, status] = fields[index]!.split(" ");
    const change = status === "A" ? "new" : status === "D" ? "deleted" : "changed";
    const file = new IncomingFile(change, mode!, sha!);
    file.included = folders === null || includedByCone(folders, fields[index + 1]!);
    changes.set(fields[index + 1]!, file);
    if (change === "new") added.push(file);
  }
  describeNewFiles(repo, added);
  return changes;
}

/** Count the commits of the server which are not merged yet. */
export function commitsBehind(repo: Repo): number {
  const result = Bun.spawnSync(["git", "rev-list", "--count", "HEAD..@{upstream}"], {
    cwd: repo.workTree,
    env: actionEnvironment(repo),
    stdout: "pipe",
    stderr: "ignore",
  });
  return result.exitCode === 0 ? Number(result.stdout.toString()) : 0;
}

/** Remove the marks of an earlier fetch, and the rows which only stood for a file on the server. */
export function clearIncoming(node: TreeNode): void {
  node.incoming = null;
  node.incomingCount = 0;
  if (!node.children) return;
  for (const [name, child] of node.children) {
    if (child.onlyOnServer) node.children.delete(name);
    else clearIncoming(child);
  }
}

/**
 * Return true when a pull would change something in the work tree. A single file can be checked out
 * although the list of folders does not include it.
 */
export function concernsCheckout(root: TreeNode, path: string, file: IncomingFile): boolean {
  const local = findNode(root, path);
  return file.included || (local !== null && local.filesCheckedOut > 0);
}

/**
 * Mark the files which differ on the server. A new file gets a row of its own, which is not
 * counted in the sizes and totals. Only the changes which concern the checkout are marked, and each
 * folder counts the marked files below it.
 */
export function applyIncoming(root: TreeNode, changes: Map<string, IncomingFile>): void {
  clearIncoming(root);
  for (const [path, incoming] of changes) {
    // A file which was deleted on both sides needs no row.
    if (incoming.change === "deleted" && findNode(root, path) === null) continue;
    const names = path.split("/");
    const relevant = concernsCheckout(root, path, incoming);
    let node = root;
    for (let index = 0; index < names.length; index++) {
      node.incomingCount += relevant ? 1 : 0;
      let child = node.children?.get(names[index]!);
      if (!child) {
        if (!node.children) break;
        const childPath = names.slice(0, index + 1).join("/");
        child = new TreeNode(names[index]!, childPath, node, index < names.length - 1);
        child.onlyOnServer = true;
        node.children.set(child.name, child);
      }
      node = child;
      // The totals of a row which only exists on the server are kept apart from the local ones.
      if (node.onlyOnServer) countIncoming(node, incoming);
    }
    node.incoming = relevant ? incoming.change : null;
  }
}

export function countIncoming(node: TreeNode, file: IncomingFile): void {
  node.serverFiles += 1;
  node.serverAnnexed += file.annexed ? 1 : 0;
  if (file.bytes === null) node.serverUnknownSize = true;
  else node.bytes += file.bytes;
}
