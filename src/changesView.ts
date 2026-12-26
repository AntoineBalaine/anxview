import { changeRows, commit, loadChanges, applyChanges, rowDiff, stage, type ChangeRow } from "./changes";
import { askPush, openEditor, openLazygit, perform, type Context } from "./main";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { chooseStorage, stagePaths, unstagePaths } from "./staging";
import type { Storage } from "./storage";
import { changesShortcuts, overlayHelp } from "./help";
import { formatQuestion, frame, overlay, questionWidth } from "./modal";
import { colors, fit, paint } from "./render";

export const changesHint = "? shortcuts   q back";

/** Read the changes again, and keep the cursor on the same row when it still exists. */
export function refreshChanges(context: Context): void {
  const previous = context.changeRows[context.changeCursor];
  context.changes = loadChanges(context.repo);
  for (const path of context.unadded.keys()) {
    // A file which was added elsewhere, or deleted, is not waiting anymore.
    if (context.changes.staged.has(path) || !existsSync(join(context.repo.workTree, path))) context.unadded.delete(path);
    else context.changes.unadded.push(path);
  }
  applyChanges(context.root, context.changes);
  context.changeRows = changeRows(context.changes);
  context.changeCursor = Math.min(context.changeCursor, Math.max(0, context.changeRows.length - 1));
  for (let index = 0; index < context.changeRows.length; index++) {
    const row = context.changeRows[index]!;
    if (row.kind === previous?.kind && row.text === previous.text) context.changeCursor = index;
  }
  // A title cannot be acted on, so the cursor starts on the row which follows it.
  if (context.changeRows[context.changeCursor]?.kind === "title") context.changeCursor += 1;
  loadDiff(context);
}

export function loadDiff(context: Context): void {
  context.diffLines = rowDiff(context.repo, context.changeRows[context.changeCursor]);
  context.diffTop = 0;
}

export function openChanges(context: Context): void {
  context.showChanges = true;
  context.changeCursor = 0;
  context.changeRows = [];
  refreshChanges(context);
}

/** Move to the next row which is not a title. */
export function moveChange(context: Context, offset: number): void {
  let index = context.changeCursor + offset;
  while (context.changeRows[index]?.kind === "title") index += offset;
  if (!context.changeRows[index]) return;
  context.changeCursor = index;
  loadDiff(context);
}

/** Stage what is not staged yet, or unstage when everything below the row is already staged. */
export function toggleStage(context: Context, row: ChangeRow): void {
  if (row.kind !== "file" && row.kind !== "folder") return;
  if (row.paths.some(context.changes.conflicts.has.bind(context.changes.conflicts))) {
    context.message = "Resolve the conflict in lazygit, which g opens.";
    return;
  }
  const action = row.staged === "all" ? unstagePaths : stagePaths;
  const error = action(context, row.paths);
  refreshChanges(context);
  if (error) context.message = error;
}

export function storageRow(context: Context, row: ChangeRow, storage: Storage): void {
  if (row.kind !== "file" && row.kind !== "folder") return;
  const message = chooseStorage(context, row, storage);
  refreshChanges(context);
  context.message = message;
}

export function editRow(context: Context, row: ChangeRow): void {
  if (row.kind !== "file") context.message = "Only a file can be edited.";
  else openEditor(context, row.paths[0]!);
}

/** Stage everything which is modified, or unstage everything when nothing is left to stage. */
export function toggleAll(context: Context): void {
  const modified = [...context.changes.modified.keys()];
  const staged = [...context.changes.staged.keys()];
  if (modified.length === 0 && staged.length === 0) return;
  const error = modified.length > 0 ? stage(context.repo, modified) : unstagePaths(context, staged);
  refreshChanges(context);
  if (error) context.message = error;
}

export function askCommitMessage(context: Context): void {
  if (context.changes.conflicts.size > 0) context.message = "Resolve the conflicts first.";
  else if (context.changes.staged.size === 0) context.message = "Nothing is staged. Press space or a first.";
  else {
    context.commitMessage = "";
    context.mode = "message";
  }
}

export function messageKey(context: Context, key: string): void {
  if (key === "\x1b") {
    context.mode = "browse";
    context.message = "Cancelled.";
  } else if (key === "\r") {
    if (context.commitMessage.trim() === "") return;
    context.mode = "browse";
    perform(context, commit.bind(null, context.commitMessage.trim()), []);
  } else if (key === "\x7f") {
    context.commitMessage = [...context.commitMessage].slice(0, -1).join("");
  } else if (key >= " ") context.commitMessage += key;
}

export function changesKey(context: Context, key: string): void {
  context.message = "";
  const row = context.changeRows[context.changeCursor];
  if (key === "q" || key === "v" || key === "\x1b") context.showChanges = false;
  else if (key === "j" || key === "\x1b[B") moveChange(context, 1);
  else if (key === "k" || key === "\x1b[A") moveChange(context, -1);
  else if (key === "J" || key === "\x1b[6~") context.diffTop = Math.min(context.diffTop + 10, Math.max(0, context.diffLines.length - 1));
  else if (key === "K" || key === "\x1b[5~") context.diffTop = Math.max(0, context.diffTop - 10);
  else if (key === " " && row) toggleStage(context, row);
  else if (key === "a") toggleAll(context);
  else if (key === "C") askCommitMessage(context);
  else if (key === "e" && row) editRow(context, row);
  else if (key === "X" && row) storageRow(context, row, "annex");
  else if (key === "T" && row) storageRow(context, row, "git");
  else if (key === "G") moveChange(context, context.changeRows.length - 1 - context.changeCursor);
  else if (key === "P") askPush(context);
  else if (key === "g") openLazygit(context);
  else if (key === "?") context.showHelp = true;
}

export function diffColor(line: string): string {
  if (line.startsWith("+")) return colors.green;
  if (line.startsWith("-")) return "31";
  return line.startsWith("@@") ? "36" : "0";
}

/** Colour the row as lazygit does: green when staged, yellow when partly staged, red otherwise. */
export function changeLine(row: ChangeRow, width: number, selected: boolean): string {
  let text = `    ${row.text}`;
  if (row.kind === "title") text = row.text;
  if (row.kind === "file") text = `${row.status} ${row.text}`;
  const fitted = fit(text, width);
  if (selected) return `\x1b[7m${fitted}\x1b[0m`;
  if (row.kind === "title") return paint(fitted, "1");
  if (row.kind === "commit") return fitted;
  const color = row.staged === "all" ? colors.green : row.staged === "partly" ? colors.yellow : "31";
  if (row.kind === "folder") return paint(fitted, color);
  // The first letter is about what is staged, and the second one about what is not.
  return paint(fitted.slice(0, 1), colors.green) + paint(fitted.slice(1, 2), "31") + paint(fitted.slice(2), color);
}

/** The list is on the left, and the changes of the row under the cursor are on the right. */
export function renderChanges(context: Context, width: number): void {
  const height = Math.max(1, (process.stdout.rows || 24) - 3);
  const listWidth = Math.max(20, Math.floor(width * 0.4));
  const diffWidth = Math.max(10, width - listWidth - 3);
  if (context.changeCursor < context.changeTop) context.changeTop = context.changeCursor;
  if (context.changeCursor >= context.changeTop + height) context.changeTop = context.changeCursor - height + 1;
  // Show the title of the first section when the cursor is on its first row.
  if (context.changeTop === 1) context.changeTop = 0;

  const lines = [`\x1b[1m${fit("Changes", width)}\x1b[0m`];
  for (let index = 0; index < height; index++) {
    const position = context.changeTop + index;
    const row = context.changeRows[position];
    let left = " ".repeat(listWidth);
    if (row) {
      left = changeLine(row, listWidth, position === context.changeCursor);
    }
    if (!row && index === 0) left = fit("Nothing to commit or push.", listWidth);
    const diffLine = (context.diffLines[context.diffTop + index] ?? "").replace(/\t/g, "  ");
    lines.push(`${left} ${paint("│", colors.grey)} ${paint(fit(diffLine, diffWidth), diffColor(diffLine))}`);
  }
  lines.push(paint(fit(context.message, width), colors.message));
  lines.push(`\x1b[2m${fit(changesHint, width)}\x1b[0m`);

  let frameText = "\x1b[H" + lines.join("\x1b[K\n") + "\x1b[K\x1b[J";
  const rows = process.stdout.rows || 24;
  if (context.mode === "message") frameText += overlayMessage(context.commitMessage, width, rows);
  if (context.mode === "confirm") frameText += overlayConfirm(context.question, width, rows);
  if (context.showHelp) frameText += overlayHelp(width, rows, changesShortcuts);
  process.stdout.write(frameText);
}

/** Draw the window in which the commit message is typed. A long message shows its end. */
export function overlayMessage(message: string, width: number, height: number): string {
  const boxWidth = Math.min(width, 72);
  const inner = boxWidth - 6;
  const visible = [...message].slice(-(inner - 1)).join("") + "█";
  return overlay(frame("Commit message", "Enter commits, Esc cancels", [fit(visible, inner)], inner), boxWidth, width, height);
}

export function overlayConfirm(question: string, width: number, height: number): string {
  return overlay(formatQuestion(question, width), questionWidth(width), width, height);
}
