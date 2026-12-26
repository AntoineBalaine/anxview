import type { TreeNode } from "./tree";
import type { Context } from "./main";

export const help = "j/k move  l/h open/close  space check out  p pull  d drop  / filter  r reload  g lazygit  q quit";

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

export function formatRow(context: Context, node: TreeNode, width: number): string {
  const depth = node.path.split("/").length - 1;
  const arrow = node.children ? (context.expanded.has(node.path) ? "▾ " : "▸ ") : "  ";
  const label = "  ".repeat(depth) + arrow + node.name + (node.children ? "/" : "");
  return `${fit(label, nameColumnWidth(width))} ${formatSize(node.bytes).padStart(8)}  ${hereMark(node)}     ${checkedOutLabel(node)}`;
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
    const row = fit(formatRow(context, node, width), width);
    lines.push(index === context.cursor ? `\x1b[7m${row}\x1b[0m` : row);
  }
  lines.push(fit("here: ● all content is on this Mac  ◐ some of it  ○ none of it", width));
  lines.push(fit("size: total in the tank   checked out: the files appear in your home folder", width));
  lines.push(fit(context.message, width));
  lines.push(`\x1b[2m${fit(help, width)}\x1b[0m`);
  process.stdout.write("\x1b[H" + lines.join("\x1b[K\n") + "\x1b[K\x1b[J");
}
