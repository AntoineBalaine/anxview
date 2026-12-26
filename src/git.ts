import { lstatSync } from "node:fs";
import { join } from "node:path";
import { logPath, writeLog } from "./log";

/** The location of the repository that the viewer works on. */
export class Repo {
  /** The targets of the links which were read already. A git object never changes. */
  linkTargets = new Map<string, string>();
  /** The size of each regular blob which was read, and its text when it is an annex pointer. */
  blobs = new Map<string, { bytes: number; pointer: string }>();
  gitDir: string;
  workTree: string;

  constructor(gitDir: string, workTree: string) {
    this.gitDir = gitDir;
    this.workTree = workTree;
  }
}

/**
 * Because the tank's git directory is not at the default place, we pass it to git through the environment.
 * We also forbid lazy fetching, so that reading the tree never contacts the server.
 */
export function readEnvironment(repo: Repo): Record<string, string | undefined> {
  return {
    ...process.env,
    GIT_DIR: repo.gitDir,
    GIT_WORK_TREE: repo.workTree,
    GIT_NO_LAZY_FETCH: "1",
    GIT_OPTIONAL_LOCKS: "0",
  };
}

/** Actions may need to download objects from the server, so lazy fetching stays enabled for them. */
export function actionEnvironment(repo: Repo): Record<string, string | undefined> {
  return { ...process.env, GIT_DIR: repo.gitDir, GIT_WORK_TREE: repo.workTree };
}

/** Run a git command that only reads, and return its raw output. */
export function readGit(repo: Repo, args: string[], input?: Buffer): Buffer {
  const result = Bun.spawnSync(["git", "-c", "core.quotePath=false", ...args], {
    cwd: repo.workTree,
    env: readEnvironment(repo),
    stdin: input ?? "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr.toString().trim()}`);
  }
  return result.stdout;
}

/** Print a message and keep it in the log. */
export function report(message: string): void {
  process.stdout.write(message);
  writeLog(message);
}

/**
 * Run a command that changes the repository. Its output is shown as it arrives, and `tee` also
 * copies it to the log. Return true on success.
 */
export function runVisible(repo: Repo, command: string[], shownAs = command.join(" ")): boolean {
  report(`\n$ ${shownAs}\n`);
  const script = 'log=$1; shift; "$@" 2>&1 | tee -a "$log"';
  const result = Bun.spawnSync(["bash", "-o", "pipefail", "-c", script, "anxview", logPath(), ...command], {
    cwd: repo.workTree,
    env: actionEnvironment(repo),
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });
  if (result.exitCode !== 0) report(`The command failed with status ${result.exitCode}.\n`);
  return result.exitCode === 0;
}

/**
 * Give the terminal to a full screen program, whose output is not worth keeping in the log. Return
 * null when it was started, or the reason why it could not be.
 */
export function runInteractive(repo: Repo, command: string[]): string | null {
  if (Bun.which(command[0]!) === null) return `The program "${command[0]}" is not installed.`;
  Bun.spawnSync(command, {
    cwd: repo.workTree,
    env: actionEnvironment(repo),
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });
  return null;
}

/** Run a git command which reads, and return its output, or an empty text when it fails. */
export function output(repo: Repo, args: string[]): string {
  const result = Bun.spawnSync(["git", "-c", "core.quotePath=false", ...args], {
    cwd: repo.workTree,
    env: readEnvironment(repo),
    stdout: "pipe",
    stderr: "ignore",
  });
  return result.stdout.toString("utf8");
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

/**
 * Run a command which changes the index without leaving the screen, and keep it in the log. Return
 * null on success, or else the first line of the error, which is never empty.
 */
export function runQuietly(repo: Repo, args: string[], shownAs = args.join(" ")): string | null {
  const result = Bun.spawnSync(["git", "--literal-pathspecs", ...args], {
    cwd: repo.workTree,
    env: actionEnvironment(repo),
    stdout: "pipe",
    stderr: "pipe",
  });
  writeLog(`\n$ git ${shownAs}\n${result.stdout.toString()}${result.stderr.toString()}`);
  if (result.exitCode === 0) return null;
  writeLog(`The command failed with status ${result.exitCode}.\n`);
  return result.stderr.toString().trim().split("\n")[0] || "The command failed. Press L in the tank view to see the log.";
}

/** The length of a command line is limited, so long lists of paths are given in groups. */
export function groupsOf(paths: string[]): string[][] {
  const groups: string[][] = [];
  for (let start = 0; start < paths.length; start += 500) groups.push(paths.slice(start, start + 500));
  return groups;
}

export function describeGroup(command: string[], group: string[]): string {
  return `${command.join(" ")} <${group.length} paths, starting with ${group[0]}>`;
}

/** Run a visible command on many paths, and stop at the first failure. */
export function runOnPaths(repo: Repo, command: string[], paths: string[]): boolean {
  for (const group of groupsOf(paths)) {
    if (!runVisible(repo, [...command, ...group], describeGroup(command, group))) return false;
  }
  return true;
}

/** Run a quiet command on many paths, and return the first error, or null. */
export function runQuietlyOnPaths(repo: Repo, args: string[], paths: string[]): string | null {
  for (const group of groupsOf(paths)) {
    const error = runQuietly(repo, [...args, ...group], describeGroup(args, group));
    if (error !== null) return error;
  }
  return null;
}

/** Return the paths whose content differs from the last commit. */
export function changedPaths(repo: Repo): Set<string> {
  const listing = readGit(repo, ["diff", "--name-only", "--no-renames", "-z", "HEAD"]).toString("utf8");
  return new Set(listing.split("\0").filter(Boolean));
}

/** Return true when something is at this path, even if it is a link which leads nowhere. */
export function isOnDisk(repo: Repo, path: string): boolean {
  try {
    lstatSync(join(repo.workTree, path));
    return true;
  } catch {
    return false;
  }
}
