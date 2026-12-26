import { closeSync, openSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { actionEnvironment, report, runVisible, type Repo } from "./git";
import { annexSize, type TreeNode } from "./tree";

/** One line of the changes view: a title, a folder, a changed file or an unpushed commit. */
export class ChangeRow {
  kind: "title" | "folder" | "file" | "commit";
  text: string;
  /** The files which the row stands for. A folder row has all the changed files below it. */
  paths: string[] = [];
  /** The two status letters of git for a file, or the identifier of a commit. */
  status = "";
  /** How much of the row is staged, which decides its colour. */
  staged: "none" | "partly" | "all" = "none";

  constructor(kind: ChangeRow["kind"], text: string) {
    this.kind = kind;
    this.text = text;
  }
}

/** The local state of the repository. */
export class LocalChanges {
  /** The status letter of each path, for the three sections which hold files. */
  conflicts = new Map<string, string>();
  staged = new Map<string, string>();
  modified = new Map<string, string>();
  commits: string[] = [];
  /** The files which were un-added in this view. They are listed so they can be added again. */
  unadded: string[] = [];
  unpushedPaths: string[] = [];
}

/** Run a git command which reads, and return its output, or an empty text when it fails. */
export function output(repo: Repo, args: string[]): string {
  const result = Bun.spawnSync(["git", "-c", "core.quotePath=false", ...args], {
    cwd: repo.workTree,
    env: { ...actionEnvironment(repo), GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1" },
    stdout: "pipe",
    stderr: "ignore",
  });
  return result.stdout.toString("utf8");
}

export const conflictCodes = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);

/** Untracked files are left out on purpose, so that drafts stay invisible. */
export function loadChanges(repo: Repo): LocalChanges {
  const changes = new LocalChanges();
  const status = output(repo, ["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=no"]);
  for (const record of status.split("\0")) {
    if (record.length < 4) continue;
    const code = record.slice(0, 2);
    const path = record.slice(3);
    if (conflictCodes.has(code)) {
      changes.conflicts.set(path, "!");
      continue;
    }
    if (code[0] !== " ") changes.staged.set(path, code[0]!);
    if (code[1] !== " ") changes.modified.set(path, code[1]!);
  }
  changes.commits = output(repo, ["log", "--format=%h %s", "@{upstream}..HEAD"]).split("\n").filter(Boolean);
  if (changes.commits.length > 0) {
    changes.unpushedPaths = output(repo, ["diff", "--name-only", "--no-renames", "-z", "@{upstream}...HEAD"])
      .split("\0")
      .filter(Boolean);
  }
  return changes;
}

export function parentFolder(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf("/")));
}

/** Return the two status letters of git: the staged change, and then the one which is not staged. */
export function statusLetters(changes: LocalChanges, path: string): string {
  if (changes.conflicts.has(path)) return "!!";
  if (changes.unadded.includes(path)) return "??";
  return (changes.staged.get(path) ?? " ") + (changes.modified.get(path) ?? " ");
}

export function stagedState(changes: LocalChanges, paths: string[]): ChangeRow["staged"] {
  let staged = 0;
  let unstaged = 0;
  for (const path of paths) {
    staged += changes.staged.has(path) ? 1 : 0;
    unstaged += changes.modified.has(path) || changes.conflicts.has(path) || changes.unadded.includes(path) ? 1 : 0;
  }
  if (staged === 0) return "none";
  return unstaged === 0 ? "all" : "partly";
}

/** Add the changed files, grouped below their folders. A file stays in place when it is staged. */
export function addFiles(rows: ChangeRow[], changes: LocalChanges): void {
  const all = new Set([...changes.conflicts.keys(), ...changes.staged.keys(), ...changes.modified.keys(), ...changes.unadded]);
  if (all.size === 0) return;
  rows.push(new ChangeRow("title", "Changed files"));
  const folders = new Map<string, string[]>();
  for (const path of [...all].sort()) {
    const folder = parentFolder(path);
    if (!folders.has(folder)) folders.set(folder, []);
    folders.get(folder)!.push(path);
  }
  for (const [folder, paths] of folders) {
    if (folder !== "") {
      const row = new ChangeRow("folder", `${folder}/`);
      row.paths = paths;
      row.staged = stagedState(changes, paths);
      rows.push(row);
    }
    for (const path of paths) {
      const row = new ChangeRow("file", (folder === "" ? "" : "  ") + path.slice(path.lastIndexOf("/") + 1));
      row.paths = [path];
      row.status = statusLetters(changes, path);
      row.staged = stagedState(changes, [path]);
      rows.push(row);
    }
  }
}

export function changeRows(changes: LocalChanges): ChangeRow[] {
  const rows: ChangeRow[] = [];
  addFiles(rows, changes);
  if (changes.commits.length > 0) rows.push(new ChangeRow("title", "Unpushed commits"));
  for (const line of changes.commits) {
    const row = new ChangeRow("commit", line);
    row.status = line.split(" ")[0]!;
    rows.push(row);
  }
  return rows;
}

/** Run a command which changes the index without leaving the screen, and keep it in the log. */
export function runQuietly(repo: Repo, args: string[]): string | null {
  const result = Bun.spawnSync(["git", "--literal-pathspecs", ...args], {
    cwd: repo.workTree,
    env: actionEnvironment(repo),
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode === 0) return null;
  return result.stderr.toString().trim().split("\n")[0] ?? "The command failed.";
}

/** Return null on success, or the error of git. Large files go to the annex as they do in lazygit. */
export function stage(repo: Repo, paths: string[]): string | null {
  return runQuietly(repo, ["add", "--sparse", "--", ...paths]);
}

export function unstage(repo: Repo, paths: string[]): string | null {
  return runQuietly(repo, ["reset", "-q", "--", ...paths]);
}

/** Commit what is staged, and nothing else. */
export function commit(message: string, repo: Repo): boolean {
  const succeeded = runVisible(repo, ["git", "commit", "-m", message]);
  if (succeeded) report("\nCommitted on this Mac. Press P to push it to the server.\n");
  return succeeded;
}

export const diffLimit = 1024 * 1024;

/** Return the size of the content which a version of a file stands for, or null. */
export function versionSize(repo: Repo, version: string): number | null {
  const size = Number(output(repo, ["cat-file", "-s", version]).trim() || "NaN");
  if (Number.isNaN(size)) return null;
  if (size > 32768) return size;
  return annexSize(output(repo, ["cat-file", "-p", version]).trim()) ?? size;
}

/** Return the size of the file on disk. An unlocked file without content is only a pointer. */
export function diskSize(repo: Repo, path: string): number | null {
  try {
    return statSync(join(repo.workTree, path)).size;
  } catch {
    return null;
  }
}

/** A file which holds a zero byte at its start is not text. */
export function looksBinary(path: string): boolean {
  const buffer = Buffer.alloc(8000);
  const descriptor = openSync(path, "r");
  const length = readSync(descriptor, buffer, 0, buffer.length, 0);
  closeSync(descriptor);
  return buffer.subarray(0, length).includes(0);
}

export function describeSize(size: number | null): string {
  return size === null ? "none" : `${size} bytes`;
}

/**
 * Return the changed lines of a file, including the content of annexed files. For a file which
 * cannot be compared line by line, only the two sizes are returned.
 */
export function fileDiff(repo: Repo, staged: boolean, path: string): string[] {
  const before = versionSize(repo, staged ? `HEAD:${path}` : `:${path}`);
  const after = staged ? versionSize(repo, `:${path}`) : diskSize(repo, path);
  const sizes = [`before: ${describeSize(before)}`, `after:  ${describeSize(after)}`];
  if ((before ?? 0) > diffLimit || (after ?? 0) > diffLimit) return ["Too large to compare.", "", ...sizes];
  if (diskSize(repo, path) !== null && looksBinary(join(repo.workTree, path))) return ["Binary file.", "", ...sizes];

  const options = ["-c", "diff.external=git annex diffdriver --text --", "--literal-pathspecs", "diff", "--ext-diff"];
  if (staged) options.push("--cached");
  const lines = output(repo, [...options, "--", path]).split("\n");
  // The headers name internal files of git-annex, so we start at the first changed block.
  const start = lines.findIndex(startsBlock);
  if (start < 0) return ["The changed lines cannot be shown. The old content may not be on this Mac.", "", ...sizes];
  return lines.slice(start, start + 2000);
}

export function startsBlock(line: string): boolean {
  return line.startsWith("@@");
}

export function rowDiff(repo: Repo, row: ChangeRow | undefined): string[] {
  if (!row) return [];
  if (row.kind === "commit") return output(repo, ["show", "--stat", "--format=%h %an, %ar%n%n%s%n", row.status]).split("\n");
  if (row.kind === "folder") return [`${row.paths.length} changed files`];
  if (row.kind !== "file") return [];
  if (row.status === "??") return ["Not added. Press space to add it."];
  if (row.status === "!!") return ["Resolve this conflict in lazygit, which g opens."];
  const path = row.paths[0]!;
  if (row.staged === "none") return fileDiff(repo, false, path);
  if (row.staged === "all") return fileDiff(repo, true, path);
  return ["Not staged:", ...fileDiff(repo, false, path), "", "Staged:", ...fileDiff(repo, true, path)];
}

export function countChange(node: TreeNode, mark: "M" | "S" | "↑" | "!"): void {
  node.changes[mark] = (node.changes[mark] ?? 0) + 1;
}

export function clearChanges(node: TreeNode): void {
  node.changes = {};
  if (!node.children) return;
  for (const child of node.children.values()) clearChanges(child);
}

/** Count a changed path on its row and on every folder above it. */
export function markPath(root: TreeNode, path: string, mark: "M" | "S" | "↑" | "!"): void {
  let node: TreeNode | undefined = root;
  countChange(root, mark);
  // A deleted file has no row anymore, but the folders above it are still counted.
  for (const name of path.split("/")) {
    node = node?.children?.get(name);
    if (node) countChange(node, mark);
  }
}

export function applyChanges(root: TreeNode, changes: LocalChanges): void {
  clearChanges(root);
  for (const path of changes.conflicts.keys()) markPath(root, path, "!");
  for (const path of changes.modified.keys()) markPath(root, path, "M");
  for (const path of changes.staged.keys()) markPath(root, path, "S");
  for (const path of changes.unpushedPaths) markPath(root, path, "↑");
}
