import type { TreeNode } from "./tree";

export function findNode(root: TreeNode, path: string): TreeNode | null {
  let node: TreeNode | undefined = root;
  for (const name of path.split("/")) node = node?.children?.get(name);
  return node ?? null;
}

/** Return true when a folder above this path is selected too. */
export function hasSelectedParent(selection: Set<string>, path: string): boolean {
  for (let slash = path.lastIndexOf("/"); slash > 0; slash = path.lastIndexOf("/", slash - 1)) {
    if (selection.has(path.slice(0, slash))) return true;
  }
  return false;
}

/**
 * Return the entries which an action applies to. As in lf, these are the selected entries, or the
 * one under the cursor when nothing is selected. An entry inside a selected folder is left out.
 */
export function targets(root: TreeNode, selection: Set<string>, current: TreeNode | undefined): TreeNode[] {
  if (selection.size === 0) return current ? [current] : [];
  const nodes: TreeNode[] = [];
  for (const path of selection) {
    const node = findNode(root, path);
    if (node && !hasSelectedParent(selection, path)) nodes.push(node);
  }
  return nodes;
}
