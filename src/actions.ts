import { unlinkSync } from "node:fs";
import { join } from "node:path";
import { actionEnvironment, readGit, runVisible, type Repo } from "./git";
import { parseIndex, type TreeNode } from "./tree";

/** Return the folders listed in the sparse checkout, which is in cone mode. */
export function sparseFolders(repo: Repo): string[] {
  const output = readGit(repo, ["sparse-checkout", "list"]).toString("utf8");
  return output.split("\n").filter(Boolean);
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
  if (paths.length === 0) return true;
  return runVisible(repo, ["git", "--literal-pathspecs", "checkout", "--ignore-skip-worktree-bits", "--", ...paths]);
}

/**
 * Change the list of folders. Git removes the files which were checked out one by one when it does
 * so, therefore we put them back, except for the ones below the folder which the user is removing.
 */
export function changeFolders(repo: Repo, args: string[], removedFolder: string | null): boolean {
  const before = singleFiles(repo);
  if (!runVisible(repo, ["git", "sparse-checkout", ...args])) return false;
  if (before.length === 0) return true;
  const output = readGit(repo, ["ls-files", "--stage", "-t", "-z"]).toString("utf8");
  const wanted = new Set(before);
  const missing: string[] = [];
  for (const file of parseIndex(output)) {
    const removed = removedFolder !== null && isInside(file.path, removedFolder);
    // Only the files which git has removed are written again, so that no local change is overwritten.
    if (!file.checkedOut && !removed && wanted.has(file.path)) missing.push(file.path);
  }
  return checkOutFiles(repo, missing);
}

export function checkOut(repo: Repo, node: TreeNode): boolean {
  if (node.filesCheckedOut === node.files) return true;
  if (!node.children) return checkOutFiles(repo, [node.path]);
  return changeFolders(repo, ["add", node.path], null);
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

export function hasLocalChanges(repo: Repo, path: string): boolean {
  const result = Bun.spawnSync(["git", "--literal-pathspecs", "diff", "--quiet", "HEAD", "--", path], {
    cwd: repo.workTree,
    env: actionEnvironment(repo),
  });
  return result.exitCode !== 0;
}

/** Remove a single file from the work tree, and tell git that its absence is intended. */
export function uncheckFile(repo: Repo, node: TreeNode): boolean {
  if (hasLocalChanges(repo, node.path)) {
    process.stdout.write("\nThe file has changes which are not committed, so it was left in place.\n");
    return false;
  }
  if (!drop(repo, node)) return false;
  if (!runVisible(repo, ["git", "update-index", "--skip-worktree", "--", node.path])) return false;
  unlinkSync(join(repo.workTree, node.path));
  return true;
}

/**
 * Remove a path from the checkout. We drop its content first, because the content would otherwise
 * keep using disk space without being visible. When git-annex refuses to drop, we change nothing.
 */
export function uncheck(repo: Repo, node: TreeNode): boolean {
  if (!node.children) return uncheckFile(repo, node);
  if (!drop(repo, node)) return false;
  const remaining: string[] = [];
  for (const folder of sparseFolders(repo)) {
    if (!isInside(folder, node.path)) remaining.push(folder);
  }
  return changeFolders(repo, ["set", ...remaining], node.path);
}

/** Check out the path when needed, and then download its content. */
export function pull(repo: Repo, node: TreeNode): boolean {
  return checkOut(repo, node) && runVisible(repo, ["git", "annex", "get", "--", node.path]);
}

/** git-annex refuses to drop content when it cannot confirm that another copy exists. */
export function drop(repo: Repo, node: TreeNode): boolean {
  return runVisible(repo, ["git", "annex", "drop", "--", node.path]);
}
