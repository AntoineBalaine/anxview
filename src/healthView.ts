import { openChanges } from "./changesView";
import { quietEnvironment } from "./refresh";
import { collectHealth, readUnused } from "./health";
import { healthShortcuts, overlayHelp } from "./help";
import type { Tally } from "./locations";
import { writeLog } from "./log";
import { moveTo, reload, stopGroup, updateRows, type Context } from "./main";
import { colors, fit, formatSize, paint, render } from "./render";
import { findNode } from "./selection";

export const healthHint = "? shortcuts   q back";

/** The number of entries which are listed below a figure. */
export const listed = 8;

/** One line of the health view. */
export class HealthRow {
  text: string;
  color = "";
  title = false;
  /** The entry of the tank which the Enter key shows, or an empty text. */
  path = "";
  /** True when the Enter key opens the changes view. */
  changes = false;

  constructor(text: string, color = "") {
    this.text = text;
    this.color = color;
  }
}

export function title(text: string): HealthRow {
  const row = new HealthRow(text, colors.blue);
  row.title = true;
  return row;
}

/** An empty line between two sections. The cursor skips it, as it skips a title. */
export function gap(): HealthRow {
  return title("");
}

export function figure(label: string, text: string, color = ""): HealthRow {
  return new HealthRow(`  ${label.padEnd(24)}${text}`, color);
}

export function count(tally: Tally): string {
  return `${formatSize(tally.bytes).padStart(7)}  ${tally.files} files`;
}

export function copyRows(context: Context, rows: HealthRow[]): void {
  const { summary, atRisk } = context.health!;
  rows.push(title("Copies of annexed files"));
  rows.push(figure("no copy recorded", count(summary.noCopy), summary.noCopy.files ? colors.yellow : ""));
  rows.push(figure("only one copy", count(summary.oneCopy), summary.oneCopy.files ? colors.yellow : colors.green));
  for (const entry of atRisk.slice(0, listed)) {
    const row = new HealthRow(`      ${count(entry.tally)}   ${entry.path}`);
    row.path = entry.path;
    rows.push(row);
  }
  if (atRisk.length > listed) rows.push(new HealthRow(`      and ${atRisk.length - listed} more`, colors.grey));
  const safeFiles = summary.annexed.files - summary.oneCopy.files - summary.noCopy.files;
  const safeBytes = summary.annexed.bytes - summary.oneCopy.bytes - summary.noCopy.bytes;
  rows.push(figure("two or more copies", `${formatSize(safeBytes).padStart(7)}  ${safeFiles} files`, colors.green));
  rows.push(figure("in plain git", count(summary.plain)));
}

export function formatDate(seconds: number): string {
  // The Swedish format is the year, the month and the day, in the local time.
  return new Date(seconds * 1000).toLocaleDateString("sv-SE");
}

export function machineRows(context: Context, rows: HealthRow[]): void {
  const { locations } = context;
  rows.push(title("Machines, with the annexed files which each one holds"));
  for (const [uuid, name] of locations.names) {
    const tally = context.health!.summary.machines.get(uuid);
    const seen = locations.seen.get(uuid);
    // The descriptions of repositories which hold nothing and never have are left out.
    if (!tally && !seen) continue;
    const holds = locations.dead.has(uuid) ? "dead, not counted" : tally ? count(tally) : "nothing";
    const label = `${fit(name, 41)} `;
    rows.push(new HealthRow(`  ${label}${holds.padEnd(24)} last change ${seen ? formatDate(seen) : "never"}`));
  }
}

export function scanLine(context: Context): HealthRow {
  const unused = context.unused;
  const last = unused === null ? "" : `${count(unused.tally)}, scanned ${formatDate(unused.scanned.getTime() / 1000)}`;
  if (context.scan !== null) return figure("unused content", last ? `${last}, scanning again…` : "scanning…", colors.yellow);
  if (context.scanError !== "") return figure("unused content", `the scan failed: ${context.scanError}, u retries`, colors.yellow);
  return figure("unused content", last ? `${last}, u scans again` : "not scanned yet, u scans");
}

export function spaceRows(context: Context, rows: HealthRow[]): void {
  const { stored } = context.health!;
  rows.push(title("Space on this machine"));
  rows.push(figure("annexed content here", `${formatSize(stored.bytes).padStart(7)}  ${stored.files} different files`));
  rows.push(scanLine(context));
  rows.push(figure("disk space still free", formatSize(context.health!.freeBytes).padStart(7)));
}

export function syncRows(context: Context, rows: HealthRow[]): void {
  const health = context.health!;
  rows.push(title("Synchronisation"));
  const uncommitted = figure("uncommitted files", String(health.uncommitted), health.uncommitted ? colors.yellow : "");
  uncommitted.changes = true;
  const unpushed = figure("unpushed commits", String(health.unpushed), health.unpushed ? colors.yellow : "");
  unpushed.changes = true;
  const behind = context.serverKnown ? String(context.root.incomingCount) : "unknown, the server was not reached";
  rows.push(uncommitted, unpushed, figure("files behind the server", behind));
}

export function problemRows(context: Context, rows: HealthRow[]): void {
  const { brokenLinks: broken, missing } = context.health!;
  rows.push(title("Problems"));
  rows.push(figure("content not here", missing.files ? `${count(missing)}, p in the tank view pulls it` : "none is missing", missing.files ? colors.yellow : colors.green));
  if (broken.length === 0) {
    rows.push(figure("links", "all of them lead to the annex of this machine", colors.green));
    return;
  }
  rows.push(figure("broken links", `${broken.length} links lead to another annex`, colors.yellow));
  for (const path of broken.slice(0, listed)) {
    const row = new HealthRow(`      ${path}`);
    row.path = path;
    rows.push(row);
  }
  if (broken.length > listed) rows.push(new HealthRow(`      and ${broken.length - listed} more`, colors.grey));
}

export function healthRows(context: Context): HealthRow[] {
  const rows: HealthRow[] = [];
  copyRows(context, rows);
  rows.push(gap());
  machineRows(context, rows);
  rows.push(gap());
  spaceRows(context, rows);
  rows.push(gap());
  syncRows(context, rows);
  rows.push(gap());
  problemRows(context, rows);
  return rows;
}

export function refreshHealth(context: Context): void {
  context.health = collectHealth(context.repo, context.locations, context.root);
  context.unused = readUnused(context.repo);
}

export function openHealth(context: Context): void {
  context.message = "Counting…";
  render(context);
  context.message = "";
  refreshHealth(context);
  context.showHealth = true;
  context.healthCursor = 1;
  context.healthTop = 0;
}

/** Move to the next row which is not a title. */
export function moveHealth(context: Context, rows: HealthRow[], offset: number): void {
  const step = Math.sign(offset);
  let index = context.healthCursor;
  for (let moved = 0; moved < Math.abs(offset); moved++) {
    let next = index + step;
    while (rows[next]?.title) next += step;
    if (!rows[next]) break;
    index = next;
  }
  context.healthCursor = index;
}

/** Open the folders above an entry, and put the cursor of the tank on it. */
export function showInTank(context: Context, path: string): void {
  const node = findNode(context.root, path);
  if (!node) return;
  for (let folder = node.parent; folder && folder !== context.root; folder = folder.parent) context.expanded.add(folder.path);
  context.showHealth = false;
  context.filter = "";
  updateRows(context);
  moveTo(context, node);
}

/**
 * Look for unused content in the background, because this reads all the branches. It gets a process
 * group of its own, so that we can also stop the git commands which it starts.
 */
export function startScan(context: Context): void {
  if (context.scan !== null) return;
  context.scanError = "";
  // A scan which is stopped by an action must start again, even when an earlier one had ended.
  context.scanned = false;
  const child = Bun.spawn(["git", "annex", "unused"], {
    cwd: context.repo.workTree,
    env: quietEnvironment(context.repo),
    stdin: "ignore",
    stdout: "ignore",
    stderr: "pipe",
    detached: true,
  });
  context.scan = child;
  void watchScan(context, child);
}

export async function watchScan(context: Context, child: NonNullable<Context["scan"]>): Promise<void> {
  // The errors are read while the command runs, so that it is never blocked by a full pipe.
  const errors = new Response(child.stderr).text();
  const status = await child.exited;
  if (context.scan !== child) return;
  context.scan = null;
  context.scanned = true;
  context.unused = readUnused(context.repo);
  if (status !== 0) {
    const text = (await errors).trim();
    writeLog(`\ngit annex unused failed:\n${text}\n`);
    context.scanError = text.split("\n").at(-1) || `it ended with the status ${status}`;
  }
  if (context.mode !== "pause") render(context);
}

/** Start the scan unless one has already run to its end since the viewer was opened. */
export function resumeScan(context: Context): void {
  if (!context.scanned) startScan(context);
}

/** Stop the scan before an action, or before the viewer ends. */
export function stopScan(context: Context): void {
  if (context.scan === null) return;
  const group = context.scan.pid;
  context.scan = null;
  context.scanError = "it was interrupted";
  stopGroup(group);
}

export function healthKey(context: Context, key: string): void {
  context.message = "";
  const rows = healthRows(context);
  const row = rows[context.healthCursor];
  if (key === "H" || key === "q" || key === "\x1b") context.showHealth = false;
  else if (key === "j" || key === "\x1b[B") moveHealth(context, rows, 1);
  else if (key === "k" || key === "\x1b[A") moveHealth(context, rows, -1);
  else if (key === "\x1b[6~" || key === "\x04") moveHealth(context, rows, 15);
  else if (key === "\x1b[5~" || key === "\x15") moveHealth(context, rows, -15);
  else if (key === "G") moveHealth(context, rows, rows.length);
  else if (key === "u") startScan(context);
  else if (key === "r") reload(context);
  else if (key === "?") context.showHelp = true;
  else if ((key === "\r" || key === "l" || key === "\x1b[C") && row?.path) showInTank(context, row.path);
  else if ((key === "\r" || key === "l" || key === "\x1b[C") && row?.changes) {
    context.showHealth = false;
    openChanges(context);
  }
}

export function renderHealth(context: Context, width: number): void {
  const screen = process.stdout.rows || 24;
  const height = Math.max(1, screen - 3);
  const rows = healthRows(context);
  context.healthCursor = Math.min(context.healthCursor, rows.length - 1);
  // The title of the first section stays visible while the cursor is on the line below it.
  const first = Math.max(0, context.healthCursor - 1);
  if (first < context.healthTop) context.healthTop = first;
  if (context.healthCursor >= context.healthTop + height) context.healthTop = context.healthCursor - height + 1;
  const lines: string[] = [];
  for (let index = context.healthTop; index < context.healthTop + height; index++) {
    const row = rows[index];
    const text = fit(row?.text ?? "", width);
    if (row && index === context.healthCursor) lines.push(`\x1b[7m${text}\x1b[0m`);
    else lines.push(row?.color ? paint(text, row.color) : text);
  }
  lines.push(fit(`Copies as recorded ${context.locations.age}. A dead disk can still be counted.`, width));
  lines.push(paint(fit(context.message || context.server, width), colors.message));
  lines.push(`\x1b[2m${fit(healthHint, width)}\x1b[0m`);
  let output = "\x1b[H" + lines.join("\x1b[K\n") + "\x1b[K\x1b[J";
  if (context.showHelp) output += overlayHelp(width, screen, healthShortcuts);
  process.stdout.write(output);
}
