import { chmodSync, constants, copyFileSync, existsSync, lstatSync, readFileSync, readlinkSync, realpathSync, renameSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isHidden, plainGitRule } from "./annex";
import { conflictCodes } from "./changes";
import { actionEnvironment, isOnDisk, output, runQuietly, runQuietlyOnPaths, type Repo } from "./git";
import { closeProjects, openProjects, projectOf } from "./projects";
import { annexedPaths, annexKey, readPointer } from "./tree";

export type Storage = "git" | "annex";

/** The line of `.gitattributes` which decides the storage of one file. */
export function storageRule(path: string, storage: Storage): string {
  const rule = plainGitRule(path);
  return storage === "git" ? rule : rule.replace(/nothing$/, "anything");
}

/**
 * Return the storage which the rules give to a file which is not added yet, or null when we cannot
 * tell, for example because a rule is about the type of the content.
 */
export function plannedStorage(repo: Repo, path: string): Storage | null {
  // Git-annex leaves hidden files in git, whatever the rules say, unless this setting is on.
  if (isHidden(path) && output(repo, ["config", "--type=bool", "annex.dotfiles"]).trim() !== "true") return "git";
  const fields = output(repo, ["check-attr", "-z", "annex.largefiles", "--", path]).split("\0");
  const expression = fields[2] ?? "unspecified";
  // Without a rule, git-annex takes every file.
  if (expression === "anything" || expression === "unspecified") return "annex";
  if (expression === "nothing") return "git";
  // Asking git-annex takes a process for each file, so we match lists of extensions ourselves.
  if (/^\(include=\*\.[^)*?]+\)(or\(include=\*\.[^)*?]+\))*$/.test(expression)) {
    for (const match of expression.matchAll(/include=\*([^)]+)/g)) {
      if (path.endsWith(match[1]!)) return "annex";
    }
    return "git";
  }
  const args = ["git", "annex", "matchexpression", expression, "--largefiles", `--file=${path}`];
  if (isOnDisk(repo, path)) args.push(`--size=${lstatSync(join(repo.workTree, path)).size}`);
  const result = Bun.spawnSync(args, { cwd: repo.workTree, env: actionEnvironment(repo), stdout: "ignore", stderr: "ignore" });
  if (result.exitCode === 0) return "annex";
  // The status 1 means that the file does not match, and any other one that there is no answer.
  return result.exitCode === 1 ? "git" : null;
}

/** Return how an added file is stored: its blob is either a link to the annex, or the content. */
export function addedStorage(repo: Repo, path: string): Storage {
  const size = Number(output(repo, ["cat-file", "-s", `:${path}`]).trim());
  if (size > 32768) return "git";
  return annexKey(output(repo, ["cat-file", "-p", `:${path}`])) === null ? "git" : "annex";
}

export function readRules(repo: Repo): string[] {
  const file = join(repo.workTree, ".gitattributes");
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, "utf8").split("\n");
  // Only the empty text after the last line break is dropped, so that blank lines are kept.
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

export function writeRules(repo: Repo, lines: string[]): string | null {
  writeFileSync(join(repo.workTree, ".gitattributes"), lines.map(endLine).join(""));
  return runQuietly(repo, ["add", "--sparse", "--", ".gitattributes"]);
}

export function endLine(line: string): string {
  return line + "\n";
}

/** Remove the lines which were written for these files, and return the number of removed lines. */
export function removeRules(lines: string[], paths: string[]): number {
  const unwanted = new Set<string>();
  for (const path of paths) unwanted.add(storageRule(path, "git")).add(storageRule(path, "annex"));
  const before = lines.length;
  for (let index = lines.length - 1; index >= 0; index--) {
    if (unwanted.has(lines[index]!)) lines.splice(index, 1);
  }
  return before - lines.length;
}

export function forgetRules(repo: Repo, paths: string[]): string | null {
  const lines = readRules(repo);
  return removeRules(lines, paths) > 0 ? writeRules(repo, lines) : null;
}

/**
 * Write a line for each file which the other rules would store differently. Without such a line,
 * git-annex could move the file back when it is edited.
 */
export function keepStorage(repo: Repo, paths: string[], storage: Storage): string | null {
  const lines = readRules(repo);
  const removed = removeRules(lines, paths);
  if (removed > 0) {
    const error = writeRules(repo, lines);
    if (error !== null) return error;
  }
  const added: string[] = [];
  for (const path of paths) {
    if (plannedStorage(repo, path) !== storage) added.push(storageRule(path, storage));
  }
  return added.length > 0 ? writeRules(repo, [...lines, ...added]) : null;
}

/**
 * Give files to git or to git-annex, without writing a rule. The files of a project are always added
 * by git, whose filter sends the large ones to the annex but leaves an ordinary file on the disk.
 * `git annex add` would replace them with links, which the project would see as changes.
 */
export function addOnce(repo: Repo, paths: string[], storage: Storage | null): string | null {
  const inside: string[] = [];
  const outside: string[] = [];
  for (const path of paths) (projectOf(repo, path) === null ? outside : inside).push(path);
  const add = ["add", "--sparse", "--"];
  if (storage === "git") add.unshift("-c", "annex.largefiles=nothing");
  const annexAdd = storage === "annex" ? ["annex", "add", "--force-large", "--"] : ["annex", "add", "--"];
  const error = runQuietlyOnPaths(repo, storage === "git" ? add : annexAdd, outside);
  if (error !== null || inside.length === 0) return error;
  if (storage === "annex") add.unshift("-c", "annex.largefiles=anything");
  const entries = openProjects(repo, inside);
  const failure = runQuietlyOnPaths(repo, add, inside);
  return closeProjects(repo, entries) ?? failure;
}

/**
 * Give files to git or to git-annex, and make sure that the ones for git really go there. Git-annex
 * can take a file back when it has recorded the copy on the disk as its own content. For such a file,
 * we make a new copy once nothing in the index leads to the annex anymore, and add it again.
 */
export function addToIndex(repo: Repo, paths: string[], storage: Storage | null): string | null {
  const error = addOnce(repo, paths, storage);
  if (error !== null || storage !== "git") return error;
  const kept = annexedPaths(repo, paths);
  if (kept.length === 0) return null;
  const failure = runQuietlyOnPaths(repo, ["rm", "--cached", "--sparse", "-f", "-q", "--"], kept);
  if (failure !== null) return failure;
  for (const path of kept) replaceWithCopy(join(repo.workTree, path));
  return addOnce(repo, kept, storage);
}

/** Add files. Without a chosen storage, the rules of the repository decide. */
export function addFiles(repo: Repo, paths: string[], storage: Storage | null): string | null {
  if (paths.length === 0) return null;
  const error = storage === null ? null : keepStorage(repo, paths, storage);
  return error ?? addToIndex(repo, paths, storage);
}

/** Replace a file, or the annexed content which a link leads to, with a new writable copy. */
export function replaceWithCopy(file: string): void {
  const copy = `${file}.anxview-restore`;
  copyFileSync(realpathSync(file), copy, constants.COPYFILE_EXCL);
  chmodSync(copy, statSync(copy).mode | 0o200);
  // A copy can keep the time of the original, by which git-annex would still recognise its content.
  utimesSync(copy, new Date(), new Date());
  renameSync(copy, file);
}

/** Replace the link of a locked annexed file with a writable copy of its content. */
export function restoreContent(file: string): void {
  if (lstatSync(file).isSymbolicLink() && readlinkSync(file).includes("annex/objects/")) replaceWithCopy(file);
}

/** Restore the content of many files, and return the paths for which this failed. */
export function restoreAll(repo: Repo, paths: string[]): string[] {
  const failed: string[] = [];
  for (const path of paths) {
    try {
      restoreContent(join(repo.workTree, path));
    } catch {
      failed.push(path);
    }
  }
  return failed;
}

/** Return true when the content of a file is on this machine, and not only its link or pointer. */
export function hasContent(repo: Repo, path: string): boolean {
  const file = join(repo.workTree, path);
  return existsSync(file) && (!statSync(file).isFile() || readPointer(file) === null);
}

/**
 * Give back the ordinary files, and remove their entries from the index. We do not use
 * `git annex unannex`, because it fails outside of the sparse checkout.
 */
export function untrackFiles(repo: Repo, paths: string[]): string | null {
  // A file which was deleted from the disk has nothing to give back.
  const annexed = annexedPaths(repo, paths.filter(isOnDisk.bind(null, repo)));
  // Everything is checked before the first change, so that a refusal leaves all the files as they were.
  for (const path of annexed) {
    if (!hasContent(repo, path)) return `The content of "${path}" is not on this machine.`;
  }
  for (const path of annexed) {
    try {
      // Git-annex recognises an unlocked file on the disk as its own, so it needs a new copy too.
      replaceWithCopy(join(repo.workTree, path));
    } catch (error) {
      return `"${path}" could not be restored: ${(error as Error).message}`;
    }
  }
  // With --cached, "-f" never deletes a file from the disk.
  return runQuietlyOnPaths(repo, ["rm", "--cached", "--sparse", "--ignore-unmatch", "-f", "-q", "--"], paths);
}

/** Undo the addition of files which are not committed yet. */
export function unaddFiles(repo: Repo, paths: string[]): string | null {
  return untrackFiles(repo, paths) ?? forgetRules(repo, paths);
}

/** Return true for a file which was added, and which has never been committed. */
export function isNewlyAdded(repo: Repo, path: string): boolean {
  const status = output(repo, ["--literal-pathspecs", "status", "--porcelain=v1", "-z", "--no-renames", "--", path]);
  return status.startsWith("A") && !conflictCodes.has(status.slice(0, 2));
}

/** Change the storage of added files which are not committed yet. */
export function switchStorage(repo: Repo, paths: string[], storage: Storage): string | null {
  const error = unaddFiles(repo, paths);
  return error ?? addFiles(repo, paths, storage);
}
