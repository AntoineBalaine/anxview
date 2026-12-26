import { chmodSync, constants, copyFileSync, existsSync, lstatSync, readFileSync, readlinkSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { plainGitRule } from "./annex";
import { output, runQuietly } from "./changes";
import { type Repo } from "./git";
import { annexSize } from "./tree";

export type Storage = "git" | "annex";

/** The line of `.gitattributes` which decides the storage of one file. */
export function storageRule(path: string, storage: Storage): string {
  const rule = plainGitRule(path);
  return storage === "git" ? rule : rule.replace(/nothing$/, "anything");
}

/** Return the storage which the rules give to a file which is not added yet. */
export function plannedStorage(repo: Repo, path: string): Storage {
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
  const result = Bun.spawnSync(args, { cwd: repo.workTree, stdout: "ignore", stderr: "ignore" });
  return result.exitCode === 0 ? "annex" : "git";
}

/** Return how an added file is stored: its blob is either a link to the annex, or the content. */
export function addedStorage(repo: Repo, path: string): Storage {
  const size = Number(output(repo, ["cat-file", "-s", `:${path}`]).trim());
  if (size > 32768) return "git";
  return annexSize(output(repo, ["cat-file", "-p", `:${path}`]).trim()) === null ? "git" : "annex";
}

export function readRules(repo: Repo): string[] {
  const file = join(repo.workTree, ".gitattributes");
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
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

/** Add files. Without a chosen storage, the rules of the repository decide. */
export function addFiles(repo: Repo, paths: string[], storage: Storage | null): string | null {
  if (paths.length === 0) return null;
  if (storage === null) return runQuietly(repo, ["annex", "add", "--", ...paths]);
  const error = keepStorage(repo, paths, storage);
  if (error !== null) return error;
  if (storage === "annex") return runQuietly(repo, ["annex", "add", "--force-large", "--", ...paths]);
  return runQuietly(repo, ["-c", "annex.largefiles=nothing", "add", "--sparse", "--", ...paths]);
}

/** Replace the link of a locked annexed file with a writable copy of its content. */
export function restoreContent(file: string): void {
  if (!lstatSync(file).isSymbolicLink() || !readlinkSync(file).includes("annex/objects/")) return;
  const copy = `${file}.anxview-restore`;
  copyFileSync(realpathSync(file), copy, constants.COPYFILE_EXCL);
  chmodSync(copy, statSync(copy).mode | 0o200);
  renameSync(copy, file);
}

/**
 * Give back the ordinary files, and remove their entries from the index. We do not use
 * `git annex unannex`, because it fails outside of the sparse checkout.
 */
export function untrackFiles(repo: Repo, paths: string[]): string | null {
  for (const path of paths) {
    try {
      restoreContent(join(repo.workTree, path));
    } catch {
      return `The content of "${path}" is not on this Mac.`;
    }
  }
  // With --cached, "-f" never deletes a file from the disk.
  return runQuietly(repo, ["rm", "--cached", "--sparse", "--ignore-unmatch", "-f", "-q", "--", ...paths]);
}

/** Undo the addition of files which are not committed yet. */
export function unaddFiles(repo: Repo, paths: string[]): string | null {
  return untrackFiles(repo, paths) ?? forgetRules(repo, paths);
}

/** Return true for a file which was added, and which has never been committed. */
export function isNewlyAdded(repo: Repo, path: string): boolean {
  const status = output(repo, ["--literal-pathspecs", "status", "--porcelain=v1", "-z", "--no-renames", "--", path]);
  return status.startsWith("A");
}

/** Change the storage of added files which are not committed yet. */
export function switchStorage(repo: Repo, paths: string[], storage: Storage): string | null {
  const error = unaddFiles(repo, paths);
  return error ?? addFiles(repo, paths, storage);
}
