import { relative } from "node:path";
import { conflictCodes, parentFolder } from "./changes";
import { output, Repo } from "./git";
import { projectOf, untrackedFiles } from "./projects";
import { addedStorage, addFiles, isNewlyAdded, plannedStorage, switchStorage, unaddFiles, type Storage } from "./storage";

/*
 * The script which lf runs when the viewer has opened it:
 *   bun lfTool.ts marks FILE...          show the state of the files of a folder
 *   bun lfTool.ts help                   print the keys
 *   bun lfTool.ts toggle                add or un-add the current file
 *   bun lfTool.ts add-annex|add-git     add it to the annex or to plain git
 */

export function records(text: string): string[] {
  return text.split("\0").filter(Boolean);
}

/** Return the untracked paths among the given ones. An untracked folder ends with a slash. */
export function untrackedPaths(repo: Repo, paths: string[]): Set<string> {
  return new Set(records(output(repo, ["--literal-pathspecs", "ls-files", "-z", "--others", "--exclude-standard", "--directory", "--", ...paths])));
}

/** Return the paths which are added and not committed yet, below the given ones. */
export function addedPaths(repo: Repo, paths: string[]): string[] {
  const status = output(repo, ["--literal-pathspecs", "status", "-z", "--porcelain=v1", "--no-renames", "--untracked-files=no", "--", ...paths]);
  const added: string[] = [];
  for (const record of records(status)) {
    if (record.startsWith("A") && !conflictCodes.has(record.slice(0, 2))) added.push(record.slice(3));
  }
  return added;
}

/** Return the text which is shown next to each path which needs one. */
export function marks(repo: Repo, paths: string[]): Map<string, string> {
  const result = new Map<string, string>();
  const untracked = untrackedPaths(repo, paths);
  const added = addedPaths(repo, paths);
  // lf shows one folder at a time, so either all the paths are in a project or none is.
  const isProject = paths.length > 0 && projectOf(repo, parentFolder(paths[0]!)) !== null;
  const inside = isProject ? untrackedFiles(repo, paths) : [];
  for (const file of inside) untracked.add(file);
  for (const path of paths) {
    if (untracked.has(path + "/") || inside.some(isBelow.bind(null, path))) result.set(path, "\x1b[33mnew\x1b[0m");
    else if (untracked.has(path)) result.set(path, `\x1b[33mnew → ${plannedStorage(repo, path) ?? "?"}\x1b[0m`);
    else if (added.includes(path)) result.set(path, `\x1b[32madded: ${addedStorage(repo, path)}\x1b[0m`);
    else if (added.some(isBelow.bind(null, path))) result.set(path, "\x1b[32madded\x1b[0m");
  }
  return result;
}

export function isBelow(folder: string, path: string): boolean {
  return path.startsWith(folder + "/");
}

/**
 * Add the selected files and folders. The rules only apply to what is not added yet. A chosen
 * storage also applies to what is added and not committed. Committed files are left alone.
 */
export function addSelection(repo: Repo, paths: string[], storage: Storage | null): string {
  const untracked = untrackedFiles(repo, paths);
  const added = storage === null ? [] : addedPaths(repo, paths).filter(isNewlyAdded.bind(null, repo));
  const error =
    addFiles(repo, untracked, storage) ?? (added.length > 0 ? switchStorage(repo, added, storage!) : null);
  if (error !== null) return error;
  const count = untracked.length + added.length;
  if (count === 0) return `Nothing to add. Committed files are moved with X and T in the viewer.`;
  return `${storage === null ? "Added" : `Stored in ${storage}:`} ${count} file(s)`;
}

/**
 * Add what is not added yet below the paths. When there is nothing left to add, un-add what was
 * added and not committed. Committed files are left alone.
 */
export function toggleSelection(repo: Repo, paths: string[]): string {
  const untracked = untrackedFiles(repo, paths);
  if (untracked.length > 0) return addSelection(repo, paths, null);
  const added = addedPaths(repo, paths).filter(isNewlyAdded.bind(null, repo));
  if (added.length === 0) return `There is nothing to add or un-add here. Conflicts are resolved in lazygit.`;
  return unaddFiles(repo, added) ?? `Un-added ${added.length} file(s)`;
}

/** The keys which the viewer adds to lf, or changes. */
export const lfHelp = `Keys added by the viewer

  space      add or un-add
  Enter, l   same on a file, open a folder
  X          store in the annex
  T          store in plain git
  ? F1       show this help
  q          back to the viewer

The other keys of lf work as usual.
`;

export function quote(text: string): string {
  return `"${text.replace(/[\\"]/g, "\\$&")}"`;
}

/** Ask the running lf to execute a command. */
export function send(command: string): void {
  Bun.spawnSync(["lf", "-remote", `send ${process.env.id} ${command}`]);
}

export function relativeToTree(repo: Repo, path: string): string {
  return relative(repo.workTree, path);
}

export function run(): void {
  if (process.argv[2] === "help") {
    // The screen is cleared, so that the list is not mixed with older output of the terminal.
    process.stdout.write(`\x1b[2J\x1b[H${lfHelp}`);
    return;
  }
  const repo = new Repo(process.env.GIT_DIR!, process.env.GIT_WORK_TREE!);
  const [action, ...args] = process.argv.slice(2);
  if (action === "marks") {
    const found = marks(repo, args.map(relativeToTree.bind(null, repo)));
    const commands: string[] = [];
    for (const file of args) {
      const mark = found.get(relativeToTree(repo, file)) ?? "";
      commands.push(`addcustominfo ${quote(file)} ${quote(mark)}`);
    }
    if (commands.length > 0) send(`:${commands.join("; ")}`);
    return;
  }
  // lf gives the selected files, or else the current one, one on each line.
  const selected = (process.env.fx ?? "").split("\n").filter(Boolean);
  const paths = selected.map(relativeToTree.bind(null, repo));
  let message: string;
  try {
    message = action === "toggle" ? toggleSelection(repo, paths) : addSelection(repo, paths, action!.slice(4) as Storage);
  } catch (error) {
    message = (error as Error).message.split("\n")[0]!;
  }
  send("unselect");
  send("reload");
  send(`echo ${quote(message)}`);
}

if (import.meta.main) run();
