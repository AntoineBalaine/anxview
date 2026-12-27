import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { groupsOf, readGit, type Repo } from "./git";
import { decodeKey, readBlobs, type LocationLog } from "./locations";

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
  /** True for a row which stands for something that this machine does not have yet. */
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
  /** For a regular file, the size of its blob in the index. */
  blobBytes = 0;
  /** The text of that blob when it is a pointer to annexed content, and else an empty text. */
  pointer = "";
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

export const pointerStart = "/annex/objects/";

/**
 * Return the key named by a link or pointer, or null when the text does not lead to annexed content.
 * Because an ordinary text can mention the folder of the annex, we only accept the two exact forms: a
 * pointer starts with that folder, and a link ends with the key twice, as a folder and as a file.
 */
export function annexKey(text: string): string | null {
  if (text.startsWith(pointerStart)) return decodeKey(text.slice(pointerStart.length).split("\n")[0]!.trim());
  const match = /(?:^|\/)annex\/objects\/(?:[^\n]*\/)?([^/\n]+)\/\1$/.exec(text);
  return match ? decodeKey(match[1]!) : null;
}

/** Return the size which is recorded in a git-annex key, or 0 when it has none. */
export function keySize(key: string): number {
  // The name follows the first "--", and it may contain anything, so we only search before it.
  const match = /-s(\d+)/.exec(key.slice(0, Math.max(0, key.indexOf("--"))));
  return match ? Number(match[1]) : 0;
}

/** Return the size of the annexed content which a text leads to, or null when it leads to none. */
export function annexSize(linkTarget: string): number | null {
  const key = annexKey(linkTarget);
  return key === null ? null : keySize(key);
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
  return text.startsWith(pointerStart) ? text.trim() : null;
}

/**
 * Read the blobs of the regular files, because one of them may be the pointer of an unlocked annexed
 * file. The disk cannot tell, since such a file looks like any other once its content is there.
 */
export function readPointers(repo: Repo, files: TrackedFile[]): void {
  const regular: TrackedFile[] = [];
  const unread = new Set<string>();
  for (const file of files) {
    if (file.mode === "120000") continue;
    regular.push(file);
    if (!repo.blobs.has(file.sha)) unread.add(file.sha);
  }
  if (unread.size > 0) rememberBlobs(repo, [...unread]);
  for (const file of regular) {
    const blob = repo.blobs.get(file.sha);
    file.blobBytes = blob?.bytes ?? 0;
    file.pointer = blob?.pointer ?? "";
  }
}

/** A blob which is not stored locally is left out, so that it is asked for again next time. */
export function rememberBlobs(repo: Repo, shas: string[]): void {
  const input = Buffer.from(shas.join("\n") + "\n");
  const headers = readGit(repo, ["cat-file", "--batch-check"], input).toString("utf8").split("\n");
  const small = new Set<string>();
  for (let index = 0; index < shas.length; index++) {
    const [sha, type, size] = headers[index]!.split(" ");
    if (type !== "blob") continue;
    repo.blobs.set(sha!, { bytes: Number(size), pointer: "" });
    if (Number(size) < 32768) small.add(sha!);
  }
  if (small.size === 0) return;
  for (const [sha, text] of readBlobs(repo, small)) {
    if (text.startsWith(pointerStart)) repo.blobs.get(sha)!.pointer = text.trim();
  }
}

/** Read the tracked files, or only the given ones, with the key and the size which the index gives them. */
export function readIndex(repo: Repo, paths: string[] | null = null): TrackedFile[] {
  const args = ["--literal-pathspecs", "ls-files", "--stage", "-t", "-z"];
  let listing = "";
  if (paths === null) listing = readGit(repo, args).toString("utf8");
  else for (const group of groupsOf(paths)) listing += readGit(repo, [...args, "--", ...group]).toString("utf8");
  const files = parseIndex(listing);
  const targets = readLinkTargets(repo, files);
  readPointers(repo, files);
  for (const file of files) {
    const text = file.mode === "120000" ? (targets.get(file.sha) ?? "") : file.pointer;
    file.key = annexKey(text);
    file.bytes = file.key === null ? file.blobBytes : (annexSize(text) ?? 0);
  }
  return files;
}

/** Return the paths, among the given ones, which the index stores in the annex. */
export function annexedPaths(repo: Repo, paths: string[]): string[] {
  const annexed: string[] = [];
  for (const file of readIndex(repo, paths)) {
    if (file.key !== null) annexed.push(file.path);
  }
  return annexed;
}

/** Look at the disk, to learn whether the content of a file is on this machine, and its real size. */
export function inspectFile(repo: Repo, file: TrackedFile): void {
  const fullPath = join(repo.workTree, file.path);
  // The existence test follows a link, so it fails when the annexed content is absent.
  if (!file.checkedOut || !existsSync(fullPath)) return;
  if (file.mode === "120000") {
    file.here = true;
    return;
  }
  const stats = statSync(fullPath);
  file.here = true;
  file.bytes = stats.size;
  if (stats.isFile() && stats.size < 32768) {
    // A file on disk which is only a pointer stands for content which is not here.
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

/** Return the files which git no longer finds as it left them on the disk. */
export function touchedPaths(repo: Repo): Set<string> {
  return new Set(readGit(repo, ["diff-files", "--name-only", "-z"]).toString("utf8").split("\0"));
}

/** Trust the record of git-annex about the content, without looking at the disk. */
export function inspectRecord(file: TrackedFile, log: LocationLog): void {
  if (!file.checkedOut) return;
  file.here = file.key === null || (log.places.get(file.key)?.includes(log.self) ?? false);
}

/**
 * Build the tree of all tracked files. This only reads the repository. With a location log, only the
 * files which were touched are looked up on the disk, because doing that for every file of a large
 * checkout takes minutes when the disk cache is cold.
 */
export function loadTree(repo: Repo, log: LocationLog | null = null): TreeNode {
  const root = new TreeNode("", "", null, true);
  const touched = log === null ? null : touchedPaths(repo);
  for (const file of readIndex(repo)) {
    // Git-annex has no record of an ordinary link, so only the disk tells whether it leads somewhere.
    const ordinaryLink = file.mode === "120000" && file.key === null;
    if (log === null || ordinaryLink || touched!.has(file.path)) inspectFile(repo, file);
    else inspectRecord(file, log);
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
