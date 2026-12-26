import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { readGit, type Repo } from "./git";
import { readBlobs } from "./locations";

/** A file or a folder of the tank. The counters of a folder summarise all the files below it. */
export class TreeNode {
  name: string;
  path: string;
  parent: TreeNode | null;
  children: Map<string, TreeNode> | null;
  files = 0;
  filesHere = 0;
  filesCheckedOut = 0;
  filesAnnexed = 0;
  bytes = 0;
  /** The annex key of a file, or null for a folder and for a file which is stored in plain git. */
  key: string | null = null;
  /** How the server differs for this file, and how many files differ below this folder. */
  incoming: "new" | "changed" | "deleted" | null = null;
  incomingCount = 0;
  /** The number of local changes of each kind at or below this row. */
  changes: Partial<Record<"M" | "S" | "↑" | "!", number>> = {};
  /** True for a row which stands for something that this Mac does not have yet. */
  onlyOnServer = false;
  /** For such a row, the number of files and of annexed files, and whether a size is unknown. */
  serverFiles = 0;
  serverAnnexed = 0;
  serverUnknownSize = false;

  constructor(name: string, path: string, parent: TreeNode | null, isFolder: boolean) {
    this.name = name;
    this.path = path;
    this.parent = parent;
    this.children = isFolder ? new Map() : null;
  }
}

/** What we know about one tracked file. */
export class TrackedFile {
  path = "";
  mode = "";
  sha = "";
  checkedOut = false;
  here = false;
  /** The size of the blob of a file which is stored in git and is not checked out. */
  blobBytes = 0;
  /** The text of that blob, when it is small enough to be a pointer to annexed content. */
  smallBlob = "";
  bytes = 0;
  key: string | null = null;
}

/** Parse the output of `git ls-files --stage -t -z`, where each record is "TAG MODE SHA STAGE<tab>PATH". */
export function parseIndex(output: string): TrackedFile[] {
  const files: TrackedFile[] = [];
  let previousPath = "";
  for (const record of output.split("\0")) {
    const tab = record.indexOf("\t");
    if (tab < 0) continue;
    const fields = record.slice(0, tab).split(" ");
    const file = new TrackedFile();
    file.path = record.slice(tab + 1);
    // A conflicted file appears once per stage, but we only want to list it once.
    if (file.path === previousPath) continue;
    previousPath = file.path;
    file.checkedOut = fields[0] !== "S";
    file.mode = fields[1]!;
    file.sha = fields[2]!;
    files.push(file);
  }
  return files;
}

/** Return the key named by a link or pointer, or null when it does not lead to annexed content. */
export function annexKey(linkTarget: string): string | null {
  if (!linkTarget.includes("annex/objects/")) return null;
  return linkTarget.slice(linkTarget.lastIndexOf("/") + 1);
}

/** Return the size recorded in a git-annex key, or null when the text is not a link to annexed content. */
export function annexSize(linkTarget: string): number | null {
  const key = annexKey(linkTarget);
  if (key === null) return null;
  const match = /-s(\d+)-/.exec(key);
  return match ? Number(match[1]) : 0;
}

/** Read the targets of all symbolic links, as far as they are stored locally. */
export function readLinkTargets(repo: Repo, files: TrackedFile[]): Map<string, string> {
  const wanted = new Set<string>();
  for (const file of files) {
    if (file.mode === "120000" && !repo.linkTargets.has(file.sha)) wanted.add(file.sha);
  }
  if (wanted.size > 0) {
    for (const [sha, target] of readBlobs(repo, wanted)) repo.linkTargets.set(sha, target);
  }
  return repo.linkTargets;
}

/** An unlocked annexed file whose content is absent is a small regular file which names its key. */
export function readPointer(path: string): string | null {
  const buffer = Buffer.alloc(512);
  const descriptor = openSync(path, "r");
  const length = readSync(descriptor, buffer, 0, buffer.length, 0);
  closeSync(descriptor);
  const text = buffer.toString("utf8", 0, length);
  return text.startsWith("/annex/objects/") ? text.trim() : null;
}

/**
 * A file which is not checked out has no file on disk to look at. We read its size from git, and we
 * read the small blobs, because one of them may be the pointer of an unlocked annexed file.
 */
export function readSkippedBlobs(repo: Repo, files: TrackedFile[]): void {
  const skipped: TrackedFile[] = [];
  for (const file of files) {
    if (!file.checkedOut && file.mode !== "120000") skipped.push(file);
  }
  if (skipped.length === 0) return;
  const input = Buffer.from(skipped.map(shaOf).join("\n") + "\n");
  const headers = readGit(repo, ["cat-file", "--batch-check"], input).toString("utf8").split("\n");
  const small = new Set<string>();
  for (let index = 0; index < skipped.length; index++) {
    const [sha, type, size] = headers[index]!.split(" ");
    if (type !== "blob") continue;
    skipped[index]!.blobBytes = Number(size);
    if (Number(size) < 32768) small.add(sha!);
  }
  const blobs = readBlobs(repo, small);
  for (const file of skipped) file.smallBlob = blobs.get(file.sha) ?? "";
}

export function shaOf(file: TrackedFile): string {
  return file.sha;
}

/** Fill in the size of a file and whether its content is on this machine. */
export function inspectFile(repo: Repo, file: TrackedFile, targets: Map<string, string>): void {
  const fullPath = join(repo.workTree, file.path);
  if (file.mode === "120000") {
    const target = targets.get(file.sha) ?? "";
    const size = annexSize(target);
    file.key = annexKey(target);
    file.bytes = size ?? 0;
    // The existence test follows the link, so it fails when the annexed content is absent.
    file.here = file.checkedOut && existsSync(fullPath);
    return;
  }
  if (!file.checkedOut) {
    const isPointer = file.smallBlob.startsWith("/annex/objects/");
    file.key = isPointer ? annexKey(file.smallBlob.trim()) : null;
    file.bytes = isPointer ? (annexSize(file.smallBlob.trim()) ?? 0) : file.blobBytes;
    return;
  }
  if (!existsSync(fullPath)) return;
  const stats = statSync(fullPath);
  file.here = true;
  file.bytes = stats.size;
  if (stats.isFile() && stats.size < 32768) {
    const pointer = readPointer(fullPath);
    if (pointer !== null) {
      file.here = false;
      file.bytes = annexSize(pointer) ?? 0;
      file.key = annexKey(pointer);
    }
  }
}

/** Add one file to the tree, and update the counters of every folder above it. */
export function insertFile(root: TreeNode, file: TrackedFile): void {
  const names = file.path.split("/");
  let node = root;
  countFile(node, file);
  for (let index = 0; index < names.length; index++) {
    const name = names[index]!;
    let child = node.children!.get(name);
    if (!child) {
      const path = names.slice(0, index + 1).join("/");
      child = new TreeNode(name, path, node, index < names.length - 1);
      node.children!.set(name, child);
    }
    node = child;
    countFile(node, file);
  }
  node.key = file.key;
}

export function countFile(node: TreeNode, file: TrackedFile): void {
  node.files += 1;
  node.filesHere += file.here ? 1 : 0;
  node.filesCheckedOut += file.checkedOut ? 1 : 0;
  node.filesAnnexed += file.key === null ? 0 : 1;
  node.bytes += file.bytes;
}

/** Build the tree of all tracked files. This only reads the repository. */
export function loadTree(repo: Repo): TreeNode {
  const output = readGit(repo, ["ls-files", "--stage", "-t", "-z"]).toString("utf8");
  const files = parseIndex(output);
  const targets = readLinkTargets(repo, files);
  readSkippedBlobs(repo, files);
  const root = new TreeNode("", "", null, true);
  for (const file of files) {
    inspectFile(repo, file, targets);
    insertFile(root, file);
  }
  return root;
}

/** Folders come before files, and each group is sorted by name. */
export function compareNodes(left: TreeNode, right: TreeNode): number {
  const leftRank = left.children ? 0 : 1;
  const rightRank = right.children ? 0 : 1;
  return leftRank - rightRank || left.name.localeCompare(right.name);
}

export function sortedChildren(node: TreeNode): TreeNode[] {
  return [...node.children!.values()].sort(compareNodes);
}

/** Append the rows which are visible below a folder, given the set of expanded folders. */
export function collectRows(node: TreeNode, expanded: Set<string>, rows: TreeNode[]): void {
  for (const child of sortedChildren(node)) {
    rows.push(child);
    if (child.children && expanded.has(child.path)) collectRows(child, expanded, rows);
  }
}

/** Count the files which are checked out without their content, and add up their size. */
export function addMissing(node: TreeNode, missing: { files: number; bytes: number }): void {
  if (node.children) {
    for (const child of node.children.values()) addMissing(child, missing);
  } else if (node.filesCheckedOut > node.filesHere) {
    missing.files += 1;
    missing.bytes += node.bytes;
  }
}
