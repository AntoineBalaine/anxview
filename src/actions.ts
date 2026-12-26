import { unlinkSync } from "node:fs";
import { join } from "node:path";
import { changedPaths, isOnDisk, output, readGit, report, runOnPaths, runVisible, type Repo } from "./git";
import { commitsBehind } from "./incoming";
import { parseIndex, readIndex, type TreeNode } from "./tree";

export const escapes: Record<string, string> = { a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" };

export function decodeEscape(_match: string, code: string): string {
  if (/^[0-7]{3}$/.test(code)) return String.fromCharCode(parseInt(code, 8));
  return escapes[code] ?? code;
}

/** Git surrounds a name with quotes, and escapes some characters, when the name has special ones. */
export function unquoteName(name: string): string {
  if (!name.startsWith('"')) return name;
  return name.slice(1, -1).replace(/\\([0-7]{3}|.)/g, decodeEscape);
}

/** Return true when only a part of the repository is checked out. */
export function isSparse(repo: Repo): boolean {
  return output(repo, ["config", "--type=bool", "core.sparseCheckout"]).trim() === "true";
}

/** Return the folders listed in the sparse checkout, which is in cone mode. */
export function sparseFolders(repo: Repo): string[] {
  const listing = readGit(repo, ["sparse-checkout", "list"]).toString("utf8");
  return listing.split("\n").filter(Boolean).map(unquoteName);
}

/** Return the listed folders which stay when some folders are removed. */
export function remainingFolders(folders: string[], removed: string[]): string[] {
  const remaining: string[] = [];
  for (const folder of folders) {
    if (coveringFolder(removed, folder) === null) remaining.push(folder);
  }
  return remaining;
}

export function isInside(path: string, folder: string): boolean {
  return path === folder || path.startsWith(folder + "/");
}

/** Return the listed folder which causes the given path to be checked out, or null. */
export function coveringFolder(folders: string[], path: string): string | null {
  for (const folder of folders) {
    if (isInside(path, folder)) return folder;
  }
  return null;
}

/**
 * Cone mode includes the listed folders, and also the files which sit directly in a parent of a
 * listed folder, including the files at the root.
 */
export function includedByCone(folders: string[], file: string): boolean {
  if (coveringFolder(folders, file) !== null) return true;
  const parent = file.slice(0, Math.max(0, file.lastIndexOf("/")));
  if (parent === "") return true;
  for (const folder of folders) {
    if (isInside(folder, parent)) return true;
  }
  return false;
}

/** Return the files which were checked out one by one, outside of what the listed folders include. */
export function singleFiles(repo: Repo): string[] {
  const output = readGit(repo, ["ls-files", "--stage", "-t", "-z"]).toString("utf8");
  const folders = sparseFolders(repo);
  const paths: string[] = [];
  for (const file of parseIndex(output)) {
    if (file.checkedOut && !includedByCone(folders, file.path)) paths.push(file.path);
  }
  return paths;
}

/** Write the files into the work tree without changing the list of folders. */
export function checkOutFiles(repo: Repo, paths: string[]): boolean {
  return runOnPaths(repo, ["git", "--literal-pathspecs", "checkout", "--ignore-skip-worktree-bits", "--"], paths);
}

/**
 * Change the list of folders. Git removes the files which were checked out one by one when it does
 * so, therefore we put them back, except for the ones below the folders which the user is removing.
 */
export function changeFolders(repo: Repo, action: "add" | "set", folders: string[], removedFolders: string[]): boolean {
  const before = singleFiles(repo);
  // Git takes a name such as "drafts [old]" for a pattern, and refuses it without "--skip-checks".
  if (!runVisible(repo, ["git", "sparse-checkout", action, "--skip-checks", ...folders])) return false;
  if (before.length === 0) return true;
  const output = readGit(repo, ["ls-files", "--stage", "-t", "-z"]).toString("utf8");
  const wanted = new Set(before);
  const missing: string[] = [];
  for (const file of parseIndex(output)) {
    const removed = coveringFolder(removedFolders, file.path) !== null;
    // Only the files which git has removed are written again, so that no local change is overwritten.
    if (!file.checkedOut && !removed && wanted.has(file.path)) missing.push(file.path);
  }
  return checkOutFiles(repo, missing);
}

export function pathsOf(nodes: TreeNode[]): string[] {
  const paths: string[] = [];
  for (const node of nodes) paths.push(node.path);
  return paths;
}

/** Check out folders and single files. The folders are added to the list in one command. */
export function checkOut(repo: Repo, nodes: TreeNode[]): boolean {
  const folders: TreeNode[] = [];
  const files: TreeNode[] = [];
  for (const node of nodes) {
    if (node.filesCheckedOut === node.files) continue;
    (node.children ? folders : files).push(node);
  }
  if (folders.length > 0 && !changeFolders(repo, "add", pathsOf(folders), [])) return false;
  return checkOutFiles(repo, pathsOf(files));
}

/** Explain why a path cannot be removed from the checkout, or return null when it can. */
export function uncheckProblem(folders: string[], node: TreeNode): string | null {
  const covering = coveringFolder(folders, node.path);
  if (covering !== null && covering !== node.path) {
    return `This is checked out through "${covering}", so you need to remove that folder instead.`;
  }
  if (!node.children && includedByCone(folders, node.path)) {
    return "Git always checks out this file, because it sits next to a folder which is checked out.";
  }
  return null;
}

/**
 * Return the files which leave the checkout when the nodes are removed. These are the files below
 * them, and also the files which cone mode only kept because they sit above a removed folder.
 */
export function leavingFiles(repo: Repo, nodes: TreeNode[]): string[] {
  const folders = sparseFolders(repo);
  const removed: string[] = [];
  const single = new Set<string>();
  for (const node of nodes) {
    if (node.children) removed.push(node.path);
    else single.add(node.path);
  }
  const remaining = remainingFolders(folders, removed);
  const leaving: string[] = [];
  const output = readGit(repo, ["ls-files", "--stage", "-t", "-z"]).toString("utf8");
  for (const file of parseIndex(output)) {
    if (!file.checkedOut) continue;
    const outOfCone = removed.length > 0 && includedByCone(folders, file.path) && !includedByCone(remaining, file.path);
    if (single.has(file.path) || coveringFolder(removed, file.path) !== null || outOfCone) leaving.push(file.path);
  }
  return leaving;
}

/**
 * Return the leaving files whose content can be dropped. Git-annex stores identical files only once,
 * so we keep the content which is also used by a file that stays checked out.
 */
export function droppableFiles(repo: Repo, leaving: string[]): string[] {
  const gone = new Set(leaving);
  const files = readIndex(repo);
  const used = new Set<string>();
  for (const file of files) {
    if (file.checkedOut && file.key !== null && !gone.has(file.path)) used.add(file.key);
  }
  const droppable: string[] = [];
  for (const file of files) {
    if (file.key !== null && gone.has(file.path) && !used.has(file.key)) droppable.push(file.path);
  }
  return droppable;
}

/** Remove single files from the work tree, and tell git that their absence is intended. */
export function uncheckFiles(repo: Repo, files: TreeNode[]): boolean {
  if (!runOnPaths(repo, ["git", "update-index", "--skip-worktree", "--"], pathsOf(files))) return false;
  for (const file of files) unlinkSync(join(repo.workTree, file.path));
  return true;
}

/**
 * Remove paths from the checkout. We drop the content of the leaving files first, because it would
 * otherwise keep using disk space without being visible. When a file has changes which are not
 * committed, or when git-annex refuses to drop, we remove nothing.
 */
export function uncheck(repo: Repo, nodes: TreeNode[]): boolean {
  const leaving = leavingFiles(repo, nodes);
  const changed = changedPaths(repo);
  for (const path of leaving) {
    if (changed.has(path)) {
      report(`\n"${path}" has changes which are not committed, so nothing was removed.\n`);
      return false;
    }
  }
  // Without any path, git-annex would drop everything, but an empty list runs no command at all.
  if (!runOnPaths(repo, ["git", "annex", "drop", "--"], droppableFiles(repo, leaving))) return false;
  const folders: TreeNode[] = [];
  const files: TreeNode[] = [];
  for (const node of nodes) (node.children ? folders : files).push(node);
  if (!uncheckFiles(repo, files)) return false;
  if (folders.length > 0) {
    const removed = pathsOf(folders);
    if (!changeFolders(repo, "set", remainingFolders(sparseFolders(repo), removed), removed)) return false;
  }
  // Git can succeed although it has left some files in place, so we look at the disk.
  for (const path of leaving) {
    if (isOnDisk(repo, path)) {
      report(`\n"${path}" is still on the disk. The output above says why.\n`);
      return false;
    }
  }
  return true;
}

/**
 * Merge the latest history of the server, and download the content of every file which is checked
 * out. A conflict is left for the user to resolve, instead of keeping both versions under new names.
 */
export function pull(repo: Repo): boolean {
  const succeeded = runVisible(repo, ["git", "annex", "pull", "--no-resolvemerge", "origin"]);
  // Git-annex can report success although nothing was merged, so we check it ourselves.
  if (commitsBehind(repo) > 0) {
    report("\nThe changes of the server were not merged. The output above says why.\n");
    return false;
  }
  return succeeded;
}
