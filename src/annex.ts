import { addToIndex, keepStorage, restoreAll, untrackFiles, type Storage } from "./storage";
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { actionEnvironment, changedPaths, report, runOnPaths, runVisible, succeeds, type Repo, output } from "./git";
import { annexedPaths, type TreeNode } from "./tree";

/** Git-annex leaves hidden files in plain git, so we do not try to move them. */
export function isHidden(path: string): boolean {
  return path.startsWith(".") || path.includes("/.");
}

/** Collect the tracked files at or below a node which are stored in plain git. */
export function plainFiles(node: TreeNode, found: TreeNode[] = []): TreeNode[] {
  if (node.children) {
    for (const child of node.children.values()) plainFiles(child, found);
  } else if (node.key === null && !node.onlyOnServer && !isHidden(node.path)) {
    found.push(node);
  }
  return found;
}

/** Collect the tracked files at or below a node which are stored in the annex. */
export function annexedFiles(node: TreeNode, found: TreeNode[] = []): TreeNode[] {
  if (node.children) {
    for (const child of node.children.values()) annexedFiles(child, found);
  } else if (node.key !== null && !isHidden(node.path)) {
    found.push(node);
  }
  return found;
}

/** Explain why the files cannot change their storage, or return null when they can. */
export function moveProblem(repo: Repo, files: TreeNode[]): string | null {
  if (files.length === 0) return "There is no file to move here.";
  // A move may write a rule, and it would commit your other edits of that file along with it.
  const untrackedRules = existsSync(join(repo.workTree, ".gitattributes")) && !succeeds(repo, ["ls-files", "--error-unmatch", ".gitattributes"]);
  if (untrackedRules || !succeeds(repo, ["diff", "--quiet", "--", ".gitattributes"])) {
    return "Commit the changes of .gitattributes first.";
  }
  for (const file of files) {
    if (file.filesCheckedOut === 0 || file.filesHere === 0) return "All these files need to be checked out and pulled first.";
  }
  // The move is committed, so that commit must not pick up anything else.
  if (!succeeds(repo, ["diff", "--cached", "--quiet"])) return "Commit or unstage your staged changes first.";
  const changed = changedPaths(repo);
  for (const file of files) {
    if (changed.has(file.path)) return `Commit the changes of "${file.path}" first.`;
  }
  return null;
}

export function pathOf(node: TreeNode): string {
  return node.path;
}

/** Name the entries in a commit message. */
export function nameOfEntries(nodes: TreeNode[]): string {
  return nodes.length === 1 ? nodes[0]!.path : `${nodes.length} entries`;
}

/** Return the text of `.gitattributes`, or null when there is no such file. */
export function saveRules(repo: Repo): string | null {
  const file = join(repo.workTree, ".gitattributes");
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

/** Put `.gitattributes` back as it was before a move, both on disk and in the index. */
export function restoreRules(repo: Repo, text: string | null): void {
  const file = join(repo.workTree, ".gitattributes");
  if (text === null) rmSync(file, { force: true });
  else writeFileSync(file, text);
  runVisible(repo, ["git", "reset", "-q", "--", ".gitattributes"]);
}

/**
 * Move the plain git files at or below a node to the annex, and commit the move.
 * Only tracked files are named, so that untracked drafts are never added.
 */
export function moveToAnnex(repo: Repo, nodes: TreeNode[]): boolean {
  const files: TreeNode[] = [];
  for (const node of nodes) plainFiles(node, files);
  const problem = moveProblem(repo, files);
  if (problem !== null) {
    report(`\n${problem}\n`);
    return false;
  }
  const paths = files.map(pathOf);
  const git = ["git", "--literal-pathspecs"];
  const rules = saveRules(repo);
  const moved =
    runOnPaths(repo, [...git, "rm", "--cached", "--sparse", "-q", "--"], paths) &&
    addMoved(repo, paths, "annex") &&
    // A line which keeps one of these files in git would move it back when it is edited.
    hasSucceeded(keepStorage(repo, paths, "annex")) &&
    runVisible(repo, ["git", "commit", "-q", "-m", `move to annex: ${nameOfEntries(nodes)}`]);
  if (!moved) {
    // Git-annex has replaced some files with links by now, so their content is put back first.
    const failed = restoreAll(repo, paths);
    // The rules come first, because git reads the files through them when it resets the index.
    restoreRules(repo, rules);
    runOnPaths(repo, [...git, "reset", "-q", "--"], paths);
    report("\nNothing was committed, and git tracks the files as before.\n");
    for (const path of failed) report(`"${path}" could not be put back, so please check it.\n`);
    return false;
  }
  report("\nThe move is committed on this machine. Press P to push it to the server.\n");
  return true;
}

/**
 * Return the `.gitattributes` line which keeps one file in plain git. Characters which have a
 * meaning in a pattern are escaped, and the pattern is quoted because a path may contain spaces.
 */
export function plainGitRule(path: string): string {
  const pattern = "/" + path.replace(/[\\*?[]/g, "\\$&");
  const quoted = pattern.replace(/[\\"]/g, "\\$&");
  return `"${quoted}" annex.largefiles=nothing`;
}

/** Add the lines which are not there yet at the end of `.gitattributes`, where they take priority. */
export function addPlainGitRules(repo: Repo, paths: string[]): void {
  const file = join(repo.workTree, ".gitattributes");
  let text = "";
  if (succeeds(repo, ["ls-files", "--error-unmatch", ".gitattributes"])) text = readFileSync(file, "utf8");
  const existing = new Set(text.split("\n"));
  let added = text === "" || text.endsWith("\n") ? "" : "\n";
  for (const path of paths) {
    const rule = plainGitRule(path);
    if (!existing.has(rule)) added += rule + "\n";
  }
  appendFileSync(file, added);
}

/** Return true when a step of a move has succeeded, or else show its error. */
export function hasSucceeded(error: string | null): boolean {
  if (error !== null) report(`\n${error}\n`);
  return error === null;
}

/** Add the files of a move, and show the error when this fails. */
export function addMoved(repo: Repo, paths: string[], storage: Storage): boolean {
  report(`\nAdding ${paths.length} file(s) to ${storage}\n`);
  return hasSucceeded(addToIndex(repo, paths, storage));
}

/** Return true when the index holds the content of all the files, and not a link or a pointer. */
export function areInGit(repo: Repo, paths: string[]): boolean {
  const kept = annexedPaths(repo, paths);
  if (kept.length > 0) report(`\nGit-annex kept ${kept.length} file(s) in the annex, such as "${kept[0]}".\n`);
  return kept.length === 0;
}

/**
 * Move the annexed files at or below a node to plain git, and commit the move. The rules
 * must be written first, because git-annex would otherwise take a file back when it is edited.
 */
export function moveToGit(repo: Repo, nodes: TreeNode[]): boolean {
  const files: TreeNode[] = [];
  for (const node of nodes) annexedFiles(node, files);
  const problem = moveProblem(repo, files);
  if (problem !== null) {
    report(`\n${problem}\n`);
    return false;
  }
  const paths = files.map(pathOf);
  const git = ["git", "--literal-pathspecs"];
  report(`\nAdding ${paths.length} rules to .gitattributes\n`);
  const rules = saveRules(repo);
  addPlainGitRules(repo, paths);
  const moved =
    runVisible(repo, ["git", "add", "--sparse", ".gitattributes"]) &&
    hasSucceeded(untrackFiles(repo, paths)) &&
    addMoved(repo, paths, "git") &&
    areInGit(repo, paths) &&
    runVisible(repo, ["git", "commit", "-q", "-m", `move to git: ${nameOfEntries(nodes)}`]);
  if (!moved) {
    restoreRules(repo, rules);
    runOnPaths(repo, [...git, "reset", "-q", "--"], paths);
    runOnPaths(repo, [...git, "checkout", "--ignore-skip-worktree-bits", "--"], paths);
    report("\nNothing was committed, and the files are stored as before.\n");
    return false;
  }
  report("\nThe move is committed on this machine. Press P to push it to the server.\n");
  return true;
}

/**
 * Send the commits, the content of annexed files which the server lacks, and the location log of
 * git-annex. A plain `git push` would only send the commits.
 *
 * `git annex push` reports success even when the server refuses to update its branch, for example
 * because files were changed on the server. We therefore check what the server's branch received.
 */
export function push(repo: Repo): boolean {
  if (!runVisible(repo, ["git", "annex", "push", "origin"])) return false;
  const ahead = commitsAhead(repo);
  if (ahead === null || ahead === 0) return true;
  report(`\nThe server did not take ${ahead} commit(s), so its files are unchanged.\n`);
  explainRefusal(repo);
  return false;
}

/**
 * Say why the server did not take the commits, and what to do about it. Git-annex does not always
 * print the reason, so we ask the server for its commits and look for some which we lack.
 */
export function explainRefusal(repo: Repo): void {
  if (!runVisible(repo, ["git", "fetch", "-q", "origin"])) return;
  const behind = Number(output(repo, ["rev-list", "--count", "HEAD..@{upstream}"]));
  if (behind > 0) {
    report(`\nThe server has ${behind} commit(s) which this machine lacks. Press p to pull them, and then P again.\n`);
    return;
  }
  report(
    "\nThis machine has all the commits of the server, so the server most likely has uncommitted changes. " +
      "Commit them on the server, and then press P again.\n",
  );
}

/** Count the commits which the server did not have the last time we heard from it, or null. */
export function commitsAhead(repo: Repo): number | null {
  const result = Bun.spawnSync(["git", "rev-list", "--count", "@{upstream}..HEAD"], {
    cwd: repo.workTree,
    env: actionEnvironment(repo),
    stderr: "ignore",
  });
  return result.exitCode === 0 ? Number(result.stdout.toString()) : null;
}
