import { lstatSync, readlinkSync, statSync } from "node:fs";
import { join } from "node:path";
import { output, runQuietly } from "./changes";
import { runInteractive, type Repo } from "./git";

/** Return true for an annexed file which is locked, which git-annex stores as a read-only link. */
export function isLocked(file: string): boolean {
  return lstatSync(file).isSymbolicLink() && readlinkSync(file).includes("annex/objects/");
}

/** Explain why a file cannot be edited, or return null when it can. */
export function editProblem(repo: Repo, path: string): string | null {
  const file = join(repo.workTree, path);
  try {
    lstatSync(file);
  } catch {
    return "This file is not on this Mac.";
  }
  try {
    statSync(file);
  } catch {
    return "The content of this file is not on this Mac. Press p in the tank view to pull it.";
  }
  return null;
}

/** The editor is the one which git uses, from core.editor, $VISUAL or $EDITOR. */
export function editorCommand(repo: Repo): string {
  return output(repo, ["var", "GIT_EDITOR"]).trim() || "vi";
}

/**
 * Open a file in the editor, and wait for it to close. A locked file is read-only, so we unlock it
 * first. We lock it again afterwards, which git-annex refuses to do when the file was changed.
 */
export function editFile(repo: Repo, path: string): string | null {
  const file = join(repo.workTree, path);
  const locked = isLocked(file);
  if (locked) {
    const error = runQuietly(repo, ["annex", "unlock", "--", path]);
    if (error !== null) return error;
  }
  runInteractive(repo, ["sh", "-c", `${editorCommand(repo)} "$@"`, "editor", file]);
  if (locked) runQuietly(repo, ["annex", "lock", "--", path]);
  return null;
}
