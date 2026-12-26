import { logPath, writeLog } from "./log";

/** The location of the repository that the viewer works on. */
export class Repo {
  /** The targets of the links which were read already. A git object never changes. */
  linkTargets = new Map<string, string>();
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

/** Give the terminal to a full screen program, whose output is not worth keeping in the log. */
export function runInteractive(repo: Repo, command: string[]): void {
  Bun.spawnSync(command, {
    cwd: repo.workTree,
    env: actionEnvironment(repo),
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });
}
