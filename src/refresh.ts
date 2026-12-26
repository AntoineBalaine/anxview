/**
 * This script runs in the background when the viewer opens. It learns what is new on the server
 * without changing any file of the work tree. It takes the git directory and the work tree as
 * arguments, and it never asks for a password.
 */
import { actionEnvironment, output, readEnvironment, readGit, Repo } from "./git";

/** Keep the SSH command which the user has configured, and add the options which prevent a question. */
export function quietSshCommand(repo: Repo): string {
  const command = process.env.GIT_SSH_COMMAND || output(repo, ["config", "core.sshCommand"]).trim() || "ssh";
  return `${command} -o BatchMode=yes -o ConnectTimeout=10`;
}

export function quietEnvironment(repo: Repo): Record<string, string | undefined> {
  return {
    ...actionEnvironment(repo),
    GIT_SSH_COMMAND: quietSshCommand(repo),
    GIT_TERMINAL_PROMPT: "0",
  };
}

export function run(repo: Repo, args: string[], input?: Buffer): void {
  const result = Bun.spawnSync(["git", ...args], {
    cwd: repo.workTree,
    env: quietEnvironment(repo),
    stdin: input ?? "ignore",
    stdout: "ignore",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    process.stderr.write(result.stderr);
    process.exit(1);
  }
}

/** Collect the identifiers of the links of the server and of all the logs of git-annex. */
export function neededBlobs(repo: Repo): string[] {
  const shas = new Set<string>();
  for (const branch of ["@{upstream}", "git-annex"]) {
    const listing = readGit(repo, ["ls-tree", "-r", "-z", branch]).toString("utf8");
    for (const record of listing.split("\0")) {
      const [mode, type, rest] = record.split(" ");
      if (type !== "blob") continue;
      if (branch === "git-annex" || mode === "120000") shas.add(rest!.slice(0, rest!.indexOf("\t")));
    }
  }
  return [...shas];
}

/**
 * The clone only downloads file contents when they are needed. The viewer never downloads while it
 * reads, so we get the small blobs which it needs here, all in one request.
 */
export function fetchMissingBlobs(repo: Repo): void {
  const shas = neededBlobs(repo);
  const check = Bun.spawnSync(["git", "cat-file", "--batch-check"], {
    cwd: repo.workTree,
    env: readEnvironment(repo),
    stdin: Buffer.from(shas.join("\n") + "\n"),
    stdout: "pipe",
  });
  const missing: string[] = [];
  for (const line of check.stdout.toString().split("\n")) {
    if (line.endsWith(" missing")) missing.push(line.split(" ")[0]!);
  }
  if (missing.length === 0) return;
  const options = ["--no-tags", "--no-write-fetch-head", "--recurse-submodules=no", "--filter=blob:none", "--stdin"];
  run(repo, ["-c", "fetch.negotiationAlgorithm=noop", "fetch", "origin", ...options], Buffer.from(missing.join("\n") + "\n"));
}

/**
 * Looking up any key makes git-annex merge the location log which we fetched, without touching the
 * work tree. The key does not exist, so the command ends with a failure status which we ignore.
 */
export function mergeLocationLog(repo: Repo): void {
  Bun.spawnSync(["git", "annex", "whereis", "--key=SHA256E-s0--anxview"], {
    cwd: repo.workTree,
    env: quietEnvironment(repo),
    stdout: "ignore",
    stderr: "ignore",
  });
}

export function refresh(repo: Repo): void {
  run(repo, ["fetch", "-q", "origin"]);
  mergeLocationLog(repo);
  fetchMissingBlobs(repo);
}

if (import.meta.main) refresh(new Repo(process.argv[2]!, process.argv[3]!));
