/** The location of the repository that the viewer works on. */
export class Repo {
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

/** Run a command that changes the repository, with its output visible to the user. Return true on success. */
export function runVisible(repo: Repo, command: string[]): boolean {
  process.stdout.write(`\n$ ${command.join(" ")}\n`);
  const result = Bun.spawnSync(command, {
    cwd: repo.workTree,
    env: actionEnvironment(repo),
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });
  return result.exitCode === 0;
}
