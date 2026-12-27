import { frame, overlay } from "./modal";
import { colors, fit, paint } from "./render";

/** The keys and what they do, as shown by the help window. */
export const shortcuts = [
  ["j k ↓ ↑", "move"],
  ["PgDn PgUp", "move by a page"],
  ["l h → ←", "open or close a folder"],
  ["space", "select or unselect"],
  ["u", "clear the selection"],
  ["v", "view the changes, stage and commit"],
  ["H", "view the health of the annex"],
  ["a", "add files, with lf"],
  ["c", "check out"],
  ["e", "edit the file"],
  ["p", "pull, and download what is checked out"],
  ["d", "drop, and remove from the checkout"],
  ["P", "push commits and annexed content"],
  ["y", "copy the full path"],
  ["w", "show or hide the details"],
  ["/", "filter by name"],
  ["Esc", "clear the filter"],
  ["r", "read the repository again"],
  ["X", "move plain git files to the annex"],
  ["T", "move annexed files to plain git"],
  ["G", "go to the bottom"],
  ["L", "show the log of the commands"],
  ["g", "open lazygit"],
  ["?", "show this help"],
  ["q", "quit"],
];

/** The keys of the changes view. */
export const changesShortcuts = [
  ["j k ↓ ↑", "move"],
  ["space", "stage or unstage a file or folder"],
  ["a", "stage all, or unstage all"],
  ["C", "commit what is staged"],
  ["P", "push commits and annexed content"],
  ["PgUp PgDn", "scroll the diff"],
  ["J K", "scroll the diff"],
  ["e", "edit the file"],
  ["X T", "store a new file in annex or git"],
  ["G", "go to the bottom"],
  ["g", "open lazygit"],
  ["?", "show this help"],
  ["q v Esc", "back to the tank"],
];

/** The keys of the health view. */
export const healthShortcuts = [
  ["j k ↓ ↑", "move"],
  ["PgDn PgUp", "move by a page"],
  ["Enter l →", "show the entry in the tank, or the changes"],
  ["u", "scan for unused content again"],
  ["r", "read the repository again"],
  ["G", "go to the bottom"],
  ["?", "show this help"],
  ["q H Esc", "back to the tank"],
];

export const keyColumnWidth = 11;

/** The window is as wide as its longest line, unless the terminal is narrower. */
export function helpWidth(width: number, keys = shortcuts): number {
  let longest = 0;
  for (const [, action] of keys) longest = Math.max(longest, action!.length);
  // Six columns are taken by the two borders and the two spaces inside each of them.
  return Math.min(width, keyColumnWidth + longest + 6);
}

/** Return the lines of the help window, which all have the same width. */
export function formatHelp(width: number, list = shortcuts): string[] {
  const inner = helpWidth(width, list) - 6;
  const content: string[] = [];
  for (const [keys, action] of list) {
    const key = paint(fit(keys!, keyColumnWidth), colors.yellow);
    content.push(key + fit(action!, inner - keyColumnWidth));
  }
  return frame("Shortcuts", "? or Esc closes", content, inner);
}

export function overlayHelp(width: number, height: number, list = shortcuts): string {
  return overlay(formatHelp(width, list), helpWidth(width, list), width, height);
}
