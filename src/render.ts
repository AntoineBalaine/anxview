import { formatDetails } from "./details";
import { renderChanges } from "./changesView";
import { renderHealth } from "./healthView";
import { overlayHelp } from "./help";
import { formatQuestion, overlay, questionWidth } from "./modal";
import { Summary, summarize } from "./locations";
import type { TreeNode } from "./tree";
import type { Context } from "./main";

export const hint = "? shortcuts   q quit";

/** We use the basic terminal colours, so that they follow the theme of the terminal. */
export const colors = { green: "32", yellow: "33", blue: "34;1", grey: "90", message: "33;1" };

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

/** Say whether git or git-annex holds the content, or both for a folder which has the two kinds. */
export function storedLabel(node: TreeNode): string {
  if (node.filesAnnexed === 0) return "git";
  return node.filesAnnexed === node.files ? "annex" : "mixed";
}

export const storedColors: Record<string, string> = { git: "35", annex: "36", mixed: "33" };

/** A "+" means that there is more than the known size, and "?" that nothing is known. */
export function serverSize(node: TreeNode): string {
  if (!node.serverUnknownSize) return formatSize(node.bytes);
  return node.bytes > 0 ? `${formatSize(node.bytes)}+` : "?";
}

/** The mark which follows the name of a file or folder which differs on the server. */
export function incomingMark(node: TreeNode): string {
  if (node.children && node.incomingCount > 0) return `  ↓${node.incomingCount}`;
  if (node.incoming) return `  ↓ ${node.incoming}`;
  // A row which only exists on the server has to be pulled before it can be checked out.
  return node.onlyOnServer ? "  new" : "";
}

/** Green for staged changes, and yellow when some changes are not staged yet, or null. */
export function stagedColor(node: TreeNode): string | null {
  if (!node.changes.S) return null;
  return node.changes.M || node.changes["!"] ? colors.yellow : colors.green;
}

/** The local changes come first, then what differs on the server. A folder shows how many. */
export function rowMark(node: TreeNode): string {
  let local = "";
  for (const mark of ["!", "M", "S", "↑"] as const) {
    const count = node.changes[mark];
    if (count) local += ` ${mark}${node.children ? count : ""}`;
  }
  return (local ? ` ${local}` : "") + incomingMark(node);
}

/** Splits a text into the characters which a reader sees, such as an emoji made of several codes. */
export const segmenter = new Intl.Segmenter();

/** Return the start of a text which takes at most `width` columns. Some characters take two of them. */
export function cutColumns(text: string, width: number): string {
  let used = 0;
  let kept = "";
  for (const { segment } of segmenter.segment(text)) {
    used += Bun.stringWidth(segment);
    if (used > width) break;
    kept += segment;
  }
  return kept;
}

/** Cut or pad a text to a given number of columns, after removing control characters. */
export function fit(text: string, width: number): string {
  let fitted = text.replace(/[\x00-\x1f\x7f]/g, "?").normalize("NFC");
  if (Bun.stringWidth(fitted) > width) fitted = cutColumns(fitted, width - 1) + "…";
  return fitted + " ".repeat(Math.max(0, width - Bun.stringWidth(fitted)));
}

/** The name column takes the width which the three other columns leave free. */
export function nameColumnWidth(width: number): number {
  return Math.max(10, width - 36);
}

export function formatHeader(context: Context, width: number): string {
  return fit(`${fit(context.repo.workTree, nameColumnWidth(width))}     size  stored  here  checked out`, width);
}

/**
 * Each column is padded before it is painted, because colour codes take no space on the screen.
 * The row under the cursor is not painted, because a colour reset would end its highlighting.
 */
export function formatRow(context: Context, node: TreeNode, width: number, selected: boolean): string {
  const depth = node.path.split("/").length - 1;
  const arrow = node.children ? (context.expanded.has(node.path) ? "▾ " : "▸ ") : "  ";
  const marked = context.selection.has(node.path);
  const label = (marked ? "▌" : " ") + "  ".repeat(depth) + arrow + node.name + (node.children ? "/" : "");
  // The mark keeps its room at the end of the column, and a long name is cut before it.
  const mark = rowMark(node);
  const columnWidth = nameColumnWidth(width);
  const labelWidth = Math.min(Bun.stringWidth(label), columnWidth - Bun.stringWidth(mark));
  const name = fit(label, labelWidth);
  const tail = fit(mark, columnWidth - labelWidth);
  const size = formatSize(node.bytes).padStart(8);
  const stored = storedLabel(node).padEnd(6);
  const here = hereMark(node);
  const checkedOut = checkedOutLabel(node).padEnd(11);
  if (node.onlyOnServer) {
    // None of such a row is on this machine yet, and its mark says why.
    const stored = node.serverAnnexed === 0 ? "git" : node.serverAnnexed === node.serverFiles ? "annex" : "mixed";
    const known = serverSize(node);
    const rest = ` ${known.padStart(8)}  ${stored.padEnd(6)}  ○     ${"no".padEnd(11)}`;
    if (selected) return `\x1b[7m${name}${tail}${rest}\x1b[0m`;
    const color = marked ? "35;1" : node.children ? colors.blue : "0";
    return `${paint(name, color)}${paint(tail, colors.yellow)}${rest}`;
  }
  if (selected) return `\x1b[7m${name}${tail} ${size}  ${stored}  ${here}     ${checkedOut}\x1b[0m`;

  let nameColor = stagedColor(node) ?? (node.children ? colors.blue : "0");
  if (marked) nameColor = "35;1";
  const paintedHere = paint(here, stateColor(node.filesHere, node.files));
  const paintedCheckedOut = paint(checkedOut, stateColor(node.filesCheckedOut, node.files));
  const paintedStored = paint(stored, storedColors[storedLabel(node)]!);
  return `${paint(name, nameColor)}${paint(tail, colors.yellow)} ${size}  ${paintedStored}  ${paintedHere}     ${paintedCheckedOut}`;
}

export function formatLegend(): string {
  const all = paint("●", colors.green);
  const some = paint("◐", colors.yellow);
  const none = paint("○", colors.grey);
  return `here: ${all} all content is on this machine  ${some} some of it  ${none} none of it`;
}

/** Keep the cursor inside the part of the list which is on the screen. */
export function scroll(context: Context, height: number): void {
  if (context.cursor < context.top) context.top = context.cursor;
  if (context.cursor >= context.top + height) context.top = context.cursor - height + 1;
}

/** Summarising a large folder takes long enough to be noticed, so we keep the result. */
export function summaryOf(context: Context, node: TreeNode): Summary {
  let summary = context.summaries.get(node);
  if (!summary) {
    summary = new Summary();
    summarize(summary, context.locations, node);
    context.summaries.set(node, summary);
  }
  return summary;
}

/** Below this width, there is not enough room for both the list and the details panel. */
export const minimumWidthForPanel = 90;

/** The panel takes a bit more than a third of the screen, as long as the list stays readable. */
export function panelWidth(width: number): number {
  if (width < minimumWidthForPanel) return 0;
  return Math.min(60, Math.max(30, Math.floor(width * 0.36)));
}

/** Return the header and the visible rows of the list, each of them `width` characters wide. */
export function formatList(context: Context, width: number, height: number): string[] {
  const lines = [`\x1b[1m${formatHeader(context, width)}\x1b[0m`];
  for (let index = context.top; index < context.top + height; index++) {
    const node = context.rows[index];
    lines.push(node ? formatRow(context, node, width, index === context.cursor) : " ".repeat(width));
  }
  return lines;
}

/** The log takes the whole screen. Its long lines were folded before, so that nothing is cut. */
export function renderLog(context: Context, width: number): void {
  const height = Math.max(1, (process.stdout.rows || 24) - 2);
  const lines = [`\x1b[1m${fit("Log of the commands", width)}\x1b[0m`];
  for (let index = context.logTop; index < context.logTop + height; index++) {
    const line = context.logLines[index];
    lines.push(line ? paint(fit(line.text, width), line.color) : "");
  }
  lines.push(`\x1b[2m${fit("j/k scroll   PgUp/PgDn page   g/G start/end   q close", width)}\x1b[0m`);
  process.stdout.write("\x1b[H" + lines.join("\x1b[K\n") + "\x1b[K\x1b[J");
}

/** Some terminals hide part of the last column, for example behind a scroll bar, so we leave it empty. */
export function screenWidth(): number {
  return (process.stdout.columns || 80) - 1;
}

export function render(context: Context): void {
  const width = screenWidth();
  if (context.showLog) {
    renderLog(context, width);
    return;
  }
  if (context.showHealth) {
    renderHealth(context, width);
    return;
  }
  if (context.showChanges) {
    renderChanges(context, width);
    return;
  }
  const height = Math.max(1, (process.stdout.rows || 24) - 5);
  scroll(context, height);
  const side = context.showDetails ? panelWidth(width) : 0;
  // Three columns are taken by the vertical separator and the spaces around it.
  const lines = formatList(context, side ? width - side - 3 : width, height);
  const selected = context.rows[context.cursor];
  if (side && selected) {
    const summary = summaryOf(context, selected);
    const panel = formatDetails(context.locations, selected, summary, side, lines.length);
    for (let index = 0; index < lines.length; index++) lines[index] += ` ${paint("│", colors.grey)} ${panel[index]}`;
  }
  lines.push(formatLegend());
  lines.push(fit("stored: annex content is transferred separately   checked out: in your home folder", width));
  const count = context.selection.size;
  const status = count > 0 ? `${count} selected (u clears)` : context.server;
  // Messages are painted, so that they are not mistaken for a part of the legend above them.
  lines.push(paint(fit(context.message || status, width), colors.message));
  lines.push(`\x1b[2m${fit(hint, width)}\x1b[0m`);
  let output = "\x1b[H" + lines.join("\x1b[K\n") + "\x1b[K\x1b[J";
  const rows = process.stdout.rows || 24;
  if (context.showHelp) output += overlayHelp(width, rows);
  if (context.mode === "confirm") {
    output += overlay(formatQuestion(context.question, width), questionWidth(width), width, rows);
  }
  process.stdout.write(output);
}
