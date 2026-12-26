import { frame, overlay } from "./modal";
import { colors, fit, paint } from "./render";

/** The keys and what they do, as shown by the help window. */
export const shortcuts = [
  ["j k ↓ ↑", "move"],
  ["PgDn PgUp", "move by a page"],
  ["l h → ←", "open or close a folder"],
  ["space", "select or unselect"],
  ["u", "clear the selection"],
  ["c", "check out"],
  ["p", "pull, and download what is checked out"],
  ["d", "drop, and remove from the checkout"],
  ["P", "push commits and annexed content"],
  ["y", "copy the full path"],
  ["w", "show or hide the details"],
  ["/", "filter by name"],
  ["Esc", "clear the filter"],
  ["r", "read the repository again"],
  ["A", "move plain git files to the annex"],
  ["G", "move annexed files to plain git"],
  ["L", "show the log of the commands"],
  ["g", "open lazygit"],
  ["?", "show this help"],
  ["q", "quit"],
];

export const keyColumnWidth = 11;

/** The window is as wide as its longest line, unless the terminal is narrower. */
export function helpWidth(width: number): number {
  let longest = 0;
  for (const [, action] of shortcuts) longest = Math.max(longest, action!.length);
  // Six columns are taken by the two borders and the two spaces inside each of them.
  return Math.min(width, keyColumnWidth + longest + 6);
}

/** Return the lines of the help window, which all have the same width. */
export function formatHelp(width: number): string[] {
  const inner = helpWidth(width) - 6;
  const content: string[] = [];
  for (const [keys, action] of shortcuts) {
    const key = paint(fit(keys!, keyColumnWidth), colors.yellow);
    content.push(key + fit(action!, inner - keyColumnWidth));
  }
  return frame("Shortcuts", "? or Esc closes", content, inner);
}

export function overlayHelp(width: number, height: number): string {
  return overlay(formatHelp(width), helpWidth(width), width, height);
}
