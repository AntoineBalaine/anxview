import { readGit, runVisible, type Repo } from "./git";
import type { TreeNode } from "./tree";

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

/** Because cone mode only accepts folders, a file is checked out through its parent folder. */
export function folderOf(node: TreeNode): string {
  return node.children ? node.path : node.parent!.path;
}

export function checkOut(repo: Repo, node: TreeNode): boolean {
  const folder = folderOf(node);
  // The files at the root are always part of a cone mode checkout.
  if (folder === "" || coveringFolder(sparseFolders(repo), folder) !== null) return true;
  return runVisible(repo, ["git", "sparse-checkout", "add", folder]);
}

/** Explain why a folder cannot be removed from the checkout, or return null when it can. */
export function uncheckProblem(folders: string[], node: TreeNode): string | null {
  if (!node.children) return "Only a folder can be removed from the checkout.";
  const covering = coveringFolder(folders, node.path);
  if (covering !== null && covering !== node.path) {
    return `This folder is checked out through "${covering}", so you need to remove that folder instead.`;
  }
  return null;
}

/**
 * Remove a folder from the checkout. We drop its content first, because the content would otherwise
 * keep using disk space without being visible. When git-annex refuses to drop, we change nothing.
 */
export function uncheck(repo: Repo, node: TreeNode): boolean {
  if (!drop(repo, node)) return false;
  const remaining: string[] = [];
  for (const folder of sparseFolders(repo)) {
    if (!isInside(folder, node.path)) remaining.push(folder);
  }
  return runVisible(repo, ["git", "sparse-checkout", "set", ...remaining]);
}

/** Check out the path when needed, and then download its content. */
export function pull(repo: Repo, node: TreeNode): boolean {
  return checkOut(repo, node) && runVisible(repo, ["git", "annex", "get", "--", node.path]);
}

/** git-annex refuses to drop content when it cannot confirm that another copy exists. */
export function drop(repo: Repo, node: TreeNode): boolean {
  return runVisible(repo, ["git", "annex", "drop", "--", node.path]);
}
