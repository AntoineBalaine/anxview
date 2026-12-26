import type { TreeNode } from "./tree";
import type { Context } from "./main";

export const help = "j/k move  l/h open/close  space check out  p pull  d drop  / filter  r reload  g lazygit  q quit";

/** We use the basic terminal colours, so that they follow the theme of the terminal. */
export const colors = { green: "32", yellow: "33", blue: "34;1", grey: "90" };

export function paint(text: string, color: string): string {
  return `\x1b[${color}m${text}\x1b[0m`;
}

/** Green means complete, yellow means partial, and grey means absent. */
export function stateColor(count: number, total: number): string {
  if (count === 0) return colors.grey;
  return count === total ? colors.green : colors.yellow;
}

export function formatSize(bytes: number): string {
  const units = ["B", "K", "M", "G", "T"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? value : value.toFixed(1)}${units[unit]}`;
}

export function hereMark(node: TreeNode): string {
  if (node.filesHere === 0) return "○";
  return node.filesHere === node.files ? "●" : "◐";
}

export function checkedOutLabel(node: TreeNode): string {
  if (node.filesCheckedOut === 0) return "no";
  return node.filesCheckedOut === node.files ? "yes" : "partly";
}

/** Cut or pad a text to a given number of characters, after removing control characters. */
export function fit(text: string, width: number): string {
  const characters = [...text.replace(/[\x00-\x1f\x7f]/g, "?").normalize("NFC")];
  if (characters.length > width) return characters.slice(0, Math.max(0, width - 1)).join("") + "…";
  return characters.join("") + " ".repeat(width - characters.length);
}

/** The name column takes the width which the three other columns leave free. */
export function nameColumnWidth(width: number): number {
  return Math.max(10, width - 28);
}

export function formatHeader(context: Context, width: number): string {
  return fit(`${fit(context.repo.workTree, nameColumnWidth(width))}     size  here  checked out`, width);
}

/**
 * Each column is padded before it is painted, because colour codes take no space on the screen.
 * The row under the cursor is not painted, because a colour reset would end its highlighting.
 */
export function formatRow(context: Context, node: TreeNode, width: number, selected: boolean): string {
  const depth = node.path.split("/").length - 1;
  const arrow = node.children ? (context.expanded.has(node.path) ? "▾ " : "▸ ") : "  ";
  const label = "  ".repeat(depth) + arrow + node.name + (node.children ? "/" : "");
  const name = fit(label, nameColumnWidth(width));
  const size = formatSize(node.bytes).padStart(8);
  const here = hereMark(node);
  const checkedOut = checkedOutLabel(node).padEnd(11);
  if (selected) return `\x1b[7m${name} ${size}  ${here}     ${checkedOut}\x1b[0m`;

  // A folder is blue, and a file which is not checked out is grey.
  let nameColor = node.filesCheckedOut === 0 ? colors.grey : "0";
  if (node.children) nameColor = colors.blue;
  const paintedHere = paint(here, stateColor(node.filesHere, node.files));
  const paintedCheckedOut = paint(checkedOut, stateColor(node.filesCheckedOut, node.files));
  return `${paint(name, nameColor)} ${size}  ${paintedHere}     ${paintedCheckedOut}`;
}

export function formatLegend(): string {
  const all = paint("●", colors.green);
  const some = paint("◐", colors.yellow);
  const none = paint("○", colors.grey);
  return `here: ${all} all content is on this Mac  ${some} some of it  ${none} none of it`;
}

/** Keep the cursor inside the part of the list which is on the screen. */
export function scroll(context: Context, height: number): void {
  if (context.cursor < context.top) context.top = context.cursor;
  if (context.cursor >= context.top + height) context.top = context.cursor - height + 1;
}

export function render(context: Context): void {
  // Some terminals hide part of the last column, for example behind a scroll bar, so we leave it empty.
  const width = (process.stdout.columns || 80) - 1;
  const height = Math.max(1, (process.stdout.rows || 24) - 5);
  scroll(context, height);
  const lines = [`\x1b[1m${formatHeader(context, width)}\x1b[0m`];
  for (let index = context.top; index < context.top + height; index++) {
    const node = context.rows[index];
    if (!node) {
      lines.push("");
      continue;
    }
    lines.push(formatRow(context, node, width, index === context.cursor));
  }
  lines.push(formatLegend());
  lines.push(fit("size: total in the tank   checked out: the files appear in your home folder", width));
  lines.push(fit(context.message, width));
  lines.push(`\x1b[2m${fit(help, width)}\x1b[0m`);
  process.stdout.write("\x1b[H" + lines.join("\x1b[K\n") + "\x1b[K\x1b[J");
}
