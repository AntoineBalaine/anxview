import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { actionEnvironment, output, runQuietly, type Repo } from "./git";

/*
 * A project is a folder of the tank which is also a git repository of its own. The tank stores its
 * files like any others, and never its ".git", so that both repositories work independently.
 */

/** Return the closest project which holds a path, or null when the path is in no project. */
export function projectOf(repo: Repo, path: string): string | null {
  for (let folder = path; folder !== "" && folder !== "."; folder = folder.slice(0, Math.max(0, folder.lastIndexOf("/")))) {
    if (existsSync(join(repo.workTree, folder, ".git"))) return folder;
  }
  return null;
}

/** The commands of a project must not inherit the location of the tank. */
export function projectEnvironment(): Record<string, string | undefined> {
  return { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined, GIT_OPTIONAL_LOCKS: "0" };
}

/**
 * Return the files of a project, without the ones which it ignores. The git of the tank does not look
 * inside a project which it does not know yet, so we ask the git of the project.
 */
export function projectFiles(repo: Repo, project: string): string[] {
  const result = Bun.spawnSync(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: join(repo.workTree, project),
    env: projectEnvironment(),
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) throw new Error(`"${project}" cannot be read: ${result.stderr.toString().trim()}`);
  const files: string[] = [];
  for (const name of new Set(result.stdout.toString("utf8").split("\0"))) {
    if (name === "") continue;
    const path = `${project}/${name.replace(/\/$/, "")}`;
    // A project can hold another one, which git lists as a single entry.
    if (existsSync(join(repo.workTree, path, ".git"))) files.push(...projectFiles(repo, path));
    else if (isFile(repo, path)) files.push(path);
  }
  return files;
}

/** Return false for a file which was deleted, and for a submodule which was never downloaded. */
export function isFile(repo: Repo, path: string): boolean {
  const stats = statSync(join(repo.workTree, path), { throwIfNoEntry: false });
  return stats !== undefined && !stats.isDirectory();
}

/** Return the paths which the rules of the tank ignore. */
export function ignoredPaths(repo: Repo, paths: string[]): Set<string> {
  const result = Bun.spawnSync(["git", "check-ignore", "-z", "--stdin"], {
    cwd: repo.workTree,
    env: actionEnvironment(repo),
    stdin: Buffer.from(paths.join("\0") + "\0"),
    stdout: "pipe",
    stderr: "ignore",
  });
  return new Set(result.stdout.toString("utf8").split("\0"));
}

export function isAtOrBelow(paths: string[], file: string): boolean {
  for (const path of paths) {
    if (path === "" || file === path || file.startsWith(path + "/")) return true;
  }
  return false;
}

/** Return the files at or below some paths which the tank does not track, including those of projects. */
export function untrackedFiles(repo: Repo, paths: string[]): string[] {
  const args = ["--literal-pathspecs", "ls-files", "-z"];
  const found = new Set<string>();
  const projects = new Set<string>();
  for (const path of paths) {
    const project = projectOf(repo, path);
    if (project !== null) projects.add(project);
  }
  for (const entry of output(repo, [...args, "--others", "--exclude-standard", "--", ...paths]).split("\0")) {
    // Git lists a project which it does not know as one entry which ends with a slash.
    if (entry.endsWith("/")) projects.add(entry.slice(0, -1));
    else if (entry !== "") found.add(entry);
  }
  if (projects.size === 0) return [...found];
  const inside: string[] = [];
  for (const project of projects) {
    for (const file of projectFiles(repo, project)) {
      if (isAtOrBelow(paths, file)) inside.push(file);
    }
  }
  const tracked = new Set(output(repo, [...args, "--", ...paths]).split("\0"));
  const ignored = ignoredPaths(repo, inside);
  for (const file of inside) {
    if (!tracked.has(file) && !ignored.has(file)) found.add(file);
  }
  return [...found];
}

/** The identifier which git gives to an empty file. */
export const emptyBlob = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";

/**
 * Git only looks inside a project when its index already has a file there. We therefore put an empty
 * entry in the index before files are added. `closeProjects` removes these entries.
 */
export function openProjects(repo: Repo, paths: string[]): string[] {
  const entries = new Set<string>();
  for (const path of paths) {
    const project = projectOf(repo, path);
    if (project !== null) entries.add(`${project}/.anxview-placeholder`);
  }
  for (const entry of entries) runQuietly(repo, ["update-index", "--add", "--cacheinfo", `100644,${emptyBlob},${entry}`]);
  return [...entries];
}

export function closeProjects(repo: Repo, entries: string[]): string | null {
  return entries.length === 0 ? null : runQuietly(repo, ["update-index", "--force-remove", "--", ...entries]);
}
