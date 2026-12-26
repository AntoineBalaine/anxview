import type { LocationLog, Summary } from "./locations";
import { colors, cutColumns, fit, formatSize, paint, serverSize } from "./render";
import type { TreeNode } from "./tree";

/** One line of the details panel, before it is padded and painted. */
export class PanelLine {
  text: string;
  color: string;

  constructor(text: string, color = "0") {
    this.text = text;
    this.color = color;
  }
}

/** Break a text between words, so that no line is wider than the panel. A longer word is cut. */
export function wrap(text: string, width: number, indent: string, color: string, lines: PanelLine[]): void {
  let current = indent;
  if (Bun.stringWidth(indent + text) <= width) {
    lines.push(new PanelLine(indent + text, color));
    return;
  }
  for (const word of text.split(" ")) {
    const candidate = current === indent ? current + word : `${current} ${word}`;
    if (Bun.stringWidth(candidate) <= width) {
      current = candidate;
      continue;
    }
    if (current !== indent) lines.push(new PanelLine(current, color));
    current = indent + word;
    while (Bun.stringWidth(current) > width) {
      let part = cutColumns(current, width);
      // A window which is too narrow for one character still has to advance.
      if (part.length <= indent.length) part = current.slice(0, indent.length + 1);
      lines.push(new PanelLine(part, color));
      current = indent + current.slice(part.length);
    }
  }
  lines.push(new PanelLine(current, color));
}

export function machineName(log: LocationLog, uuid: string): string {
  return log.names.get(uuid) ?? uuid;
}

/** Describe the copies of a single file. */
export function describeFile(log: LocationLog, summary: Summary, width: number, lines: PanelLine[]): void {
  lines.push(new PanelLine(formatSize(summary.annexed.bytes + summary.plain.bytes)), new PanelLine(""));
  if (summary.plain.files > 0) {
    wrap("This file is stored in plain git, not in the annex.", width, "", "0", lines);
    return;
  }
  if (summary.machines.size === 0) {
    wrap("git-annex has no record of a copy.", width, "", colors.yellow, lines);
    return;
  }
  lines.push(new PanelLine(`Copies: ${summary.machines.size}`, summary.machines.size > 1 ? colors.green : colors.yellow));
  for (const uuid of summary.machines.keys()) wrap(machineName(log, uuid), width, "  ", "0", lines);
}

/** Describe the copies of all the files in a folder. */
export function describeFolder(log: LocationLog, summary: Summary, width: number, lines: PanelLine[]): void {
  lines.push(new PanelLine(`${summary.annexed.files} annexed files`));
  lines.push(new PanelLine(`${summary.plain.files} files in plain git`));
  for (const [uuid, tally] of summary.machines) {
    lines.push(new PanelLine(""));
    wrap(machineName(log, uuid), width, "", colors.blue, lines);
    wrap(`${tally.files} of ${summary.annexed.files} files, ${formatSize(tally.bytes)}`, width, "  ", "0", lines);
  }
  for (const [uuid, tally] of summary.oneCopyOn) {
    lines.push(new PanelLine(""));
    wrap(`Only one copy, on ${machineName(log, uuid)}:`, width, "", colors.yellow, lines);
    wrap(`${tally.files} files, ${formatSize(tally.bytes)}`, width, "  ", colors.yellow, lines);
  }
  if (summary.noCopy.files > 0) {
    lines.push(new PanelLine(""));
    wrap(`No recorded copy: ${summary.noCopy.files} files`, width, "", colors.yellow, lines);
  }
}

/** Return exactly `height` painted lines, each of them `width` characters wide. */
export function formatDetails(
  log: LocationLog,
  node: TreeNode,
  summary: Summary,
  width: number,
  height: number,
): string[] {
  const lines: PanelLine[] = [];
  wrap(node.name + (node.children ? "/" : ""), width, "", "1", lines);
  if (node.onlyOnServer) {
    wrap("New on the server. Press p to pull it.", width, "", colors.yellow, lines);
    const size = serverSize(node);
    wrap(`${node.serverFiles} files, ${size}`, width, "", "0", lines);
    return paintLines(lines, width, height);
  }
  if (node.children) describeFolder(log, summary, width, lines);
  else describeFile(log, summary, width, lines);
  lines.push(new PanelLine(""));
  wrap(`Copies as recorded ${log.age}.`, width, "", colors.grey, lines);
  return paintLines(lines, width, height);
}

/** Cut or pad the lines to the size of the panel, and paint them. */
export function paintLines(lines: PanelLine[], width: number, height: number): string[] {
  if (lines.length > height) {
    const hidden = lines.length - height + 1;
    lines.splice(height - 1, hidden, new PanelLine(`… ${hidden} more lines`, colors.grey));
  }
  const painted: string[] = [];
  for (let index = 0; index < height; index++) {
    const line = lines[index] ?? new PanelLine("");
    painted.push(paint(fit(line.text, width), line.color));
  }
  return painted;
}

/** Cut the long lines into pieces which fit on the screen. The pieces of a command keep its colour. */
export function foldLog(lines: string[], width: number): PanelLine[] {
  const folded: PanelLine[] = [];
  for (const line of lines) {
    const color = line.startsWith("$ ") ? colors.yellow : "0";
    let rest = line;
    do {
      // At least one character is taken, so that a very narrow screen cannot stop the progress.
      const piece = cutColumns(rest, width) || rest.slice(0, 1);
      folded.push(new PanelLine(piece, color));
      rest = rest.slice(piece.length);
    } while (rest !== "");
  }
  return folded;
}
