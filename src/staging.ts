import { stage, unstage, type ChangeRow } from "./changes";
import type { Context } from "./main";
import { addedStorage, addFiles, switchStorage, unaddFiles, type Storage } from "./storage";

/** Add the files again which were un-added in the changes view, with the storage which they had. */
export function addAgain(context: Context, paths: string[]): string | null {
  for (const path of paths) {
    const error = addFiles(context.repo, [path], context.unadded.get(path)!);
    if (error !== null) return error;
    context.unadded.delete(path);
  }
  return null;
}

export function stagePaths(context: Context, paths: string[]): string | null {
  const untracked: string[] = [];
  const tracked: string[] = [];
  for (const path of paths) {
    if (context.unadded.has(path)) untracked.push(path);
    // Git refuses a path which has nothing left to stage, such as a deletion which is staged already.
    else if (context.changes.modified.has(path)) tracked.push(path);
  }
  if (tracked.length > 0) {
    const error = stage(context.repo, tracked);
    if (error !== null) return error;
  }
  return addAgain(context, untracked);
}

/**
 * Unstage files. A new file is un-added instead, because a plain reset would leave an annexed file
 * as an untracked link. We remember it, so that it stays in the list and can be added again.
 */
export function unstagePaths(context: Context, paths: string[]): string | null {
  const added: string[] = [];
  const changed: string[] = [];
  for (const path of paths) (context.changes.staged.get(path) === "A" ? added : changed).push(path);
  if (changed.length > 0) {
    const error = unstage(context.repo, changed);
    if (error !== null) return error;
  }
  for (const path of added) context.unadded.set(path, addedStorage(context.repo, path));
  return added.length > 0 ? unaddFiles(context.repo, added) : null;
}

/** Move the new files of a row to the annex or to plain git. */
export function chooseStorage(context: Context, row: ChangeRow, storage: Storage): string {
  const added: string[] = [];
  let untracked = 0;
  for (const path of row.paths) {
    if (context.changes.staged.get(path) === "A") added.push(path);
    else if (context.unadded.has(path)) {
      context.unadded.set(path, storage);
      untracked += 1;
    }
  }
  if (added.length === 0 && untracked === 0) return "Only new files can be changed here. Use X or T in the tank view.";
  const error = added.length > 0 ? switchStorage(context.repo, added, storage) : null;
  return error ?? `${added.length + untracked} file(s) will be stored in ${storage}.`;
}
