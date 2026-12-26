import { keepStorage, untrackFiles } from "./storage";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { actionEnvironment, report, runVisible, type Repo } from "./git";
import type { TreeNode } from "./tree";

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

export function succeeds(repo: Repo, args: string[]): boolean {
  const result = Bun.spawnSync(["git", "--literal-pathspecs", ...args], {
    cwd: repo.workTree,
    env: actionEnvironment(repo),
    stdout: "ignore",
    stderr: "ignore",
  });
  return result.exitCode === 0;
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
  for (const file of files) {
    if (file.filesCheckedOut === 0 || file.filesHere === 0) return "All these files need to be checked out and pulled first.";
  }
  // The move is committed, so that commit must not pick up anything else.
  if (!succeeds(repo, ["diff", "--cached", "--quiet"])) return "Commit or unstage your staged changes first.";
  for (const file of files) {
    if (!succeeds(repo, ["diff", "--quiet", "HEAD", "--", file.path])) {
      return `Commit the changes of "${file.path}" first.`;
    }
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

/** Run a command on many paths, in groups which stay below the length limit of a command line. */
export function runOnPaths(repo: Repo, command: string[], paths: string[]): boolean {
  for (let start = 0; start < paths.length; start += 500) {
    const group = paths.slice(start, start + 500);
    const shownAs = `${command.join(" ")} <${group.length} paths, starting with ${group[0]}>`;
    if (!runVisible(repo, [...command, ...group], shownAs)) return false;
  }
  return true;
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
  const moved =
    runOnPaths(repo, [...git, "rm", "--cached", "--sparse", "-q", "--"], paths) &&
    runOnPaths(repo, ["git", "annex", "add", "--force-large", "--"], paths) &&
    // A line which keeps one of these files in git would move it back when it is edited.
    keepStorage(repo, paths, "annex") === null &&
    runVisible(repo, ["git", "commit", "-q", "-m", `move to annex: ${nameOfEntries(nodes)}`]);
  if (!moved) {
    runOnPaths(repo, [...git, "reset", "-q", "--"], paths);
    report("\nNothing was committed, and git tracks the files as before.\n");
    return false;
  }
  report("\nThe move is committed on this Mac. Press P to push it to the server.\n");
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

/**
 * Move the annexed files at or below a node to plain git, and commit the move. The rules
 * must be written first, because git-annex would otherwise take a file back when it is edited.
 */
export function moveToGit(repo: Repo, nodes: TreeNode[]): boolean {
  const files: TreeNode[] = [];
  for (const node of nodes) annexedFiles(node, files);
  let problem = moveProblem(repo, files);
  if (problem === null && !succeeds(repo, ["diff", "--quiet", "--", ".gitattributes"])) {
    problem = "Commit the changes of .gitattributes first.";
  }
  if (problem !== null) {
    report(`\n${problem}\n`);
    return false;
  }
  const paths = files.map(pathOf);
  const git = ["git", "--literal-pathspecs"];
  report(`\nAdding ${paths.length} rules to .gitattributes\n`);
  addPlainGitRules(repo, paths);
  const moved =
    runVisible(repo, ["git", "add", "--sparse", ".gitattributes"]) &&
    untrackFiles(repo, paths) === null &&
    runOnPaths(repo, [...git, "-c", "annex.largefiles=nothing", "add", "--sparse", "--"], paths) &&
    runVisible(repo, ["git", "commit", "-q", "-m", `move to git: ${nameOfEntries(nodes)}`]);
  if (!moved) {
    runOnPaths(repo, [...git, "reset", "-q", "--"], [...paths, ".gitattributes"]);
    runOnPaths(repo, [...git, "checkout", "--ignore-skip-worktree-bits", "--"], [...paths, ".gitattributes"]);
    report("\nNothing was committed, and the files are stored as before.\n");
    return false;
  }
  report("\nThe move is committed on this Mac. Press P to push it to the server.\n");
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
  report(
    `\nThe server did not take ${ahead} commit(s), so its files are unchanged. It may have uncommitted ` +
      "changes, or commits which you have not pulled. The output above says why.\n",
  );
  return false;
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
