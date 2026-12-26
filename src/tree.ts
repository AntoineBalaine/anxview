import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { readGit, type Repo } from "./git";

/** A file or a folder of the tank. The counters of a folder summarise all the files below it. */
export class TreeNode {
  name: string;
  path: string;
  parent: TreeNode | null;
  children: Map<string, TreeNode> | null;
  files = 0;
  filesHere = 0;
  filesCheckedOut = 0;
  bytes = 0;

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
  bytes = 0;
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

/** Return the size recorded in a git-annex key, or null when the text is not a link to annexed content. */
export function annexSize(linkTarget: string): number | null {
  if (!linkTarget.includes("annex/objects/")) return null;
  const key = linkTarget.slice(linkTarget.lastIndexOf("/") + 1);
  const match = /-s(\d+)-/.exec(key);
  return match ? Number(match[1]) : 0;
}

/**
 * Read the targets of all symbolic links in a single `git cat-file` process.
 * The blobs which are not stored locally are left out of the result.
 */
export function readLinkTargets(repo: Repo, files: TrackedFile[]): Map<string, string> {
  const wanted = new Set<string>();
  for (const file of files) {
    if (file.mode === "120000") wanted.add(file.sha);
  }
  const targets = new Map<string, string>();
  if (wanted.size === 0) return targets;

  const input = Buffer.from([...wanted].join("\n") + "\n");
  const output = readGit(repo, ["cat-file", "--batch"], input);
  let offset = 0;
  while (offset < output.length) {
    const endOfHeader = output.indexOf(10, offset);
    const header = output.toString("utf8", offset, endOfHeader).split(" ");
    offset = endOfHeader + 1;
    if (header[1] === "missing") continue;
    const size = Number(header[2]);
    targets.set(header[0]!, output.toString("utf8", offset, offset + size));
    offset += size + 1;
  }
  return targets;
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

/** Fill in the size of a file and whether its content is on this machine. */
export function inspectFile(repo: Repo, file: TrackedFile, targets: Map<string, string>): void {
  const fullPath = join(repo.workTree, file.path);
  if (file.mode === "120000") {
    const size = annexSize(targets.get(file.sha) ?? "");
    file.bytes = size ?? 0;
    // The existence test follows the link, so it fails when the annexed content is absent.
    file.here = file.checkedOut && existsSync(fullPath);
    return;
  }
  if (!file.checkedOut || !existsSync(fullPath)) return;
  const stats = statSync(fullPath);
  file.here = true;
  file.bytes = stats.size;
  if (stats.isFile() && stats.size < 32768) {
    const pointer = readPointer(fullPath);
    if (pointer !== null) {
      file.here = false;
      file.bytes = annexSize(pointer) ?? 0;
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
}

export function countFile(node: TreeNode, file: TrackedFile): void {
  node.files += 1;
  node.filesHere += file.here ? 1 : 0;
  node.filesCheckedOut += file.checkedOut ? 1 : 0;
  node.bytes += file.bytes;
}

/** Build the tree of all tracked files. This only reads the repository. */
export function loadTree(repo: Repo): TreeNode {
  const output = readGit(repo, ["ls-files", "--stage", "-t", "-z"]).toString("utf8");
  const files = parseIndex(output);
  const targets = readLinkTargets(repo, files);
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
