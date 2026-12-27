import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { applyChanges, loadChanges, LocalChanges, type ChangeRow } from "./changes";
import { changesKey, messageKey, openChanges, refreshChanges } from "./changesView";
import { annexedFiles, commitsAhead, moveProblem, push, moveToAnnex, moveToGit, plainFiles } from "./annex";
import { copyToClipboard } from "./clipboard";
import { checkOut, coveringFolder, isSparse, leavingFiles, pathsOf, pull, sparseFolders, uncheck, uncheckProblem } from "./actions";
import { output, Repo, runInteractive } from "./git";
import { foldLog, type PanelLine } from "./details";
import { readLog, writeLog } from "./log";
import { editFile, editProblem } from "./edit";
import { openLf } from "./lf";
import type { Health, Unused } from "./health";
import { healthKey, openHealth, refreshHealth, resumeScan, stopScan } from "./healthView";
import type { Storage } from "./storage";
import { applyIncoming, incomingChanges } from "./incoming";
import { applyJournal, loadLocations, type LocationLog, type Summary } from "./locations";
import { formatSize, render, screenWidth } from "./render";
import { findNode, targets } from "./selection";
import { addMissing, collectRows, loadTree, TreeNode } from "./tree";

export type Mode = "browse" | "filter" | "confirm" | "pause" | "message";
export type Action = (repo: Repo, nodes: TreeNode[]) => boolean;

/** All the state of the running viewer. The functions receive it as an argument and modify it. */
export class Context {
  repo: Repo;
  root: TreeNode;
  rows: TreeNode[] = [];
  expanded = new Set<string>();
  cursor = 0;
  top = 0;
  filter = "";
  message = "";
  question = "";
  mode: Mode = "browse";
  pendingAction: Action | null = null;
  pendingNodes: TreeNode[] = [];
  /** The paths which were marked with the space bar. */
  selection = new Set<string>();
  locations: LocationLog;
  /** The commit of the git-annex branch from which the locations were read. */
  locationsVersion = "";
  showDetails = true;
  showHelp = false;
  showLog = false;
  logLines: PanelLine[] = [];
  logTop = 0;
  showChanges = false;
  changes = new LocalChanges();
  changeRows: ChangeRow[] = [];
  changeCursor = 0;
  changeTop = 0;
  diffLines: string[] = [];
  diffTop = 0;
  commitMessage = "";
  /** The files which were un-added in the changes view, with the storage which they had. */
  unadded = new Map<string, Storage>();
  /** What we know about the server, shown when there is no other message. */
  server = "";
  /** True once we have heard from the server, so that we can say how many files are behind it. */
  serverKnown = false;
  fetching: ReturnType<typeof startRefresh> | null = null;
  summaries = new Map<TreeNode, Summary>();
  showHealth = false;
  health: Health | null = null;
  /** The result of the last scan for unused content, or null when there was none. */
  unused: Unused | null = null;
  healthCursor = 0;
  healthTop = 0;
  /** The scan for unused content, while it runs. */
  scan: Bun.Subprocess<"ignore", "ignore", "pipe"> | null = null;
  scanError = "";
  /** True once a scan has run to its end, so that we do not start another one on our own. */
  scanned = false;

  constructor(repo: Repo, root: TreeNode, locations: LocationLog) {
    this.locations = locations;
    this.repo = repo;
    this.root = root;
  }
}

/** Recompute the visible rows. The filter keeps the rows whose name contains the typed text. */
export function updateRows(context: Context): void {
  const rows: TreeNode[] = [];
  collectRows(context.root, context.expanded, rows);
  const filter = context.filter.toLowerCase();
  context.rows = [];
  for (const row of rows) {
    if (row.name.toLowerCase().includes(filter)) context.rows.push(row);
  }
  context.cursor = Math.max(0, Math.min(context.cursor, context.rows.length - 1));
}

export function moveTo(context: Context, node: TreeNode): void {
  const index = context.rows.indexOf(node);
  if (index >= 0) context.cursor = index;
}

/**
 * Run the background script, without waiting for it. It gets a process group of its own, so that we
 * can also stop the git commands which it starts.
 */
export function startRefresh(repo: Repo) {
  const script = join(import.meta.dir, "refresh.ts");
  return Bun.spawn([process.execPath, script, repo.gitDir, repo.workTree], {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "pipe",
    detached: true,
  });
}

/** Mark what differs on the server, and keep the cursor on the same path. */
export function showIncoming(context: Context): void {
  const path = context.rows[context.cursor]?.path;
  const changes = incomingChanges(context.repo);
  applyIncoming(context.root, changes);
  applyChanges(context.root, loadChanges(context.repo));
  updateRows(context);
  restoreCursor(context, path);
  context.summaries.clear();
  describeServer(context);
}

export function describeServer(context: Context): void {
  const count = context.root.incomingCount;
  context.server = count === 0 ? "Everything checked out is up to date." : `${count} checked out files are behind the server.`;
}

export function restoreCursor(context: Context, path: string | undefined): void {
  for (let index = 0; index < context.rows.length; index++) {
    if (context.rows[index]!.path === path) context.cursor = index;
  }
}

export async function watchRefresh(context: Context): Promise<void> {
  const child = startRefresh(context.repo);
  context.fetching = child;
  context.server = "Checking the server…";
  const status = await child.exited;
  // An action stops the check, because both would write to the repository at once.
  if (context.fetching !== child) return;
  context.fetching = null;
  if (status === 0) {
    try {
      refreshLocations(context);
      context.serverKnown = true;
      showIncoming(context);
      if (context.showHealth) refreshHealth(context);
    } catch (error) {
      showError(context, error);
    }
  } else {
    const error = (await new Response(child.stderr).text()).trim().split("\n")[0];
    context.server = `Could not reach the server: ${error}`;
  }
  // The scan waits for the check of the server, so that the two do not slow each other down.
  resumeScan(context);
  if (context.mode !== "pause") render(context);
}

/** Return true while a process of the group is running. */
export function isGroupRunning(group: number): boolean {
  try {
    process.kill(-group, 0);
    return true;
  } catch {
    return false;
  }
}

/** Stop a process with the commands which it has started, and wait until they have ended. */
export function stopGroup(group: number): void {
  try {
    process.kill(-group, "SIGTERM");
  } catch {
    // The process has just ended on its own, so there is nothing to stop.
    return;
  }
  for (let attempt = 0; attempt < 100 && isGroupRunning(group); attempt++) Bun.sleepSync(20);
}

/** Stop the background script with its git commands, and wait until they have let go of the repository. */
export function stopRefresh(context: Context): void {
  if (context.fetching === null) return;
  const group = context.fetching.pid;
  context.fetching = null;
  context.server = "The check of the server was interrupted.";
  stopGroup(group);
}

/** Stop what runs in the background, because it would compete with an action for the repository. */
export function stopBackground(context: Context): void {
  stopRefresh(context);
  stopScan(context);
}

/** Return the commit of the git-annex branch, which changes when the location record does. */
export function recordVersion(repo: Repo): string {
  return output(repo, ["rev-parse", "git-annex"]);
}

/**
 * Bring the location record up to date. Reading all of it takes a while, so we only do it when its
 * branch has moved. The version is read first, so that a commit which is made in the meantime is
 * noticed the next time.
 */
export function refreshLocations(context: Context): void {
  const version = recordVersion(context.repo);
  if (version === context.locationsVersion) {
    applyJournal(context.repo, context.locations);
    return;
  }
  context.locations = loadLocations(context.repo);
  context.locationsVersion = version;
}

/** Read the repository again, while keeping the cursor on the same path. */
export function reload(context: Context): void {
  const path = context.rows[context.cursor]?.path;
  refreshLocations(context);
  context.root = loadTree(context.repo, context.locations);
  context.summaries.clear();
  applyIncoming(context.root, incomingChanges(context.repo));
  if (context.serverKnown) describeServer(context);
  updateRows(context);
  restoreCursor(context, path);
  // The marks of the local changes belong to the tree which was just read.
  if (context.showChanges) refreshChanges(context);
  else applyChanges(context.root, loadChanges(context.repo));
  if (context.showHealth) refreshHealth(context);
}

/**
 * Come back from a program which used the terminal. Reading the repository takes a moment, so we
 * draw what we had before, instead of leaving the screen blank.
 */
export function returnToScreen(context: Context): void {
  const message = context.message;
  enterScreen();
  context.message = "Reading the tank…";
  render(context);
  context.message = message;
  reload(context);
  // An action stops the scan, so it is started again when the action is over.
  resumeScan(context);
}

export function enterScreen(): void {
  process.stdin.setRawMode(true);
  process.stdout.write("\x1b[?1049h\x1b[?25l\x1b[?7l");
}

export function leaveScreen(): void {
  process.stdin.setRawMode(false);
  process.stdout.write("\x1b[?7h\x1b[?25h\x1b[?1049l");
}

/**
 * Show an unexpected error on the screen, and keep its details in the log. The error can happen while
 * another program has the terminal, so we take the screen back first.
 */
export function showError(context: Context, error: unknown): void {
  const details = error instanceof Error ? (error.stack ?? error.message) : String(error);
  writeLog(`\nUnexpected error: ${details}\n`);
  enterScreen();
  context.mode = "browse";
  context.message = `Error: ${error instanceof Error ? error.message : String(error)}`;
}

/** Give the terminal back before the program ends on an error which nothing has handled. */
export function onFatalError(error: unknown): void {
  leaveScreen();
  console.error(error);
  process.exit(1);
}

/** Run an action outside of the full screen view, so that the user can read its output. */
export function perform(context: Context, action: Action, nodes: TreeNode[]): void {
  stopBackground(context);
  leaveScreen();
  const succeeded = action(context.repo, nodes);
  // A pull has contacted the server, even when the check at the start could not.
  if (succeeded && action === pull) context.serverKnown = true;
  // The selection is used up by the action, but it is kept after a failure so that it can be retried.
  if (succeeded && nodes.length > 0) context.selection.clear();
  process.stdout.write(`\n${succeeded ? "Done." : "The command failed."} Press any key to go back.\n`);
  process.stdin.setRawMode(true);
  context.message = succeeded ? "Done." : "The last command failed.";
  context.mode = "pause";
}

export function ask(context: Context, question: string, action: Action, nodes: TreeNode[]): void {
  context.question = question;
  context.pendingAction = action;
  context.pendingNodes = nodes;
  context.mode = "confirm";
}

/** Name the entries, and count their files. The counted files can be more than the named entries hold. */
export function describe(nodes: TreeNode[], counted = nodes): string {
  const total = { files: 0, bytes: 0 };
  for (const node of counted) {
    total.files += node.files;
    total.bytes += node.bytes;
  }
  const name = nodes.length === 1 ? `"${nodes[0]!.path}"` : `${nodes.length} selected entries`;
  return `${name} (${total.files} files, ${formatSize(total.bytes)})`;
}

export function askCheckOut(context: Context, nodes: TreeNode[]): void {
  const absent: TreeNode[] = [];
  for (const node of nodes) {
    if (node.filesCheckedOut < node.files) absent.push(node);
  }
  if (absent.length === 0) {
    context.message = "This is already checked out. Use d to remove it.";
    return;
  }
  ask(context, `Check out ${describe(absent)}?`, checkOut, absent);
}

/** Ask about all the files which leave the checkout, and not only about those of the entries. */
export function removalQuestion(context: Context, nodes: TreeNode[]): string {
  const paths = pathsOf(nodes);
  const leaving: TreeNode[] = [];
  let outside = 0;
  for (const path of leavingFiles(context.repo, nodes)) {
    const node = findNode(context.root, path);
    if (node) leaving.push(node);
    if (coveringFolder(paths, path) === null) outside += 1;
  }
  const question = `Drop the content of ${describe(nodes, leaving)} and remove it from the checkout?`;
  if (outside === 0) return question;
  return `${question} This includes ${outside} file(s) which sit in the folders above, and which git removes too.`;
}

/** Dropping the content and removing the path from the checkout are done together. */
export function askRemove(context: Context, nodes: TreeNode[]): void {
  const present: TreeNode[] = [];
  for (const node of nodes) {
    if (node.filesCheckedOut > 0) present.push(node);
  }
  if (present.length === 0) {
    context.message = "This is not checked out.";
    return;
  }
  if (!isSparse(context.repo)) {
    context.message = "Everything is checked out, because this repository has no sparse checkout.";
    return;
  }
  const folders = sparseFolders(context.repo);
  for (const node of present) {
    const problem = uncheckProblem(folders, node);
    if (problem !== null) {
      context.message = `${node.path}: ${problem}`;
      return;
    }
  }
  ask(context, removalQuestion(context, present), uncheck, present);
}

export function copyPaths(context: Context, nodes: TreeNode[]): void {
  const paths: string[] = [];
  for (const node of nodes) paths.push(join(context.repo.workTree, node.path));
  const copied = paths.length === 1 ? paths[0]! : `${paths.length} paths`;
  context.message = copyToClipboard(paths.join("\n")) ? `Copied ${copied}` : "No clipboard program was found.";
}

/** Mark or unmark the entry under the cursor, and move down, as lf does. */
export function toggleSelection(context: Context, node: TreeNode): void {
  if (!context.selection.delete(node.path)) context.selection.add(node.path);
  moveCursor(context, 1);
}

export function openNode(context: Context, node: TreeNode): void {
  if (!node.children) return;
  context.expanded.add(node.path);
  updateRows(context);
}

/** Close an open folder, or else move to the parent folder. */
export function closeNode(context: Context, node: TreeNode): void {
  if (context.expanded.delete(node.path)) updateRows(context);
  else if (node.parent && node.parent !== context.root) moveTo(context, node.parent);
}

export function openLazygit(context: Context): void {
  stopBackground(context);
  leaveScreen();
  const error = runInteractive(context.repo, ["lazygit"]);
  returnToScreen(context);
  if (error !== null) context.message = error;
}

/** Edit a file outside of the full screen view, and read the repository again afterwards. */
export function openEditor(context: Context, path: string): void {
  const problem = editProblem(context.repo, path);
  if (problem !== null) {
    context.message = problem;
    return;
  }
  stopBackground(context);
  leaveScreen();
  const error = editFile(context.repo, path);
  returnToScreen(context);
  if (error !== null) context.message = error;
}

export function editNode(context: Context, node: TreeNode): void {
  if (node.children) context.message = "Only a file can be edited.";
  else openEditor(context, node.path);
}

/** Open lf in the folder of the entry, to choose the files to add. */
export function addFromFolder(context: Context, node: TreeNode | undefined): void {
  let folder = node ?? context.root;
  if (!folder.children) folder = folder.parent ?? context.root;
  const path = join(context.repo.workTree, folder.path);
  if (!existsSync(path)) {
    context.message = "This folder is not checked out.";
    return;
  }
  stopBackground(context);
  leaveScreen();
  const succeeded = openLf(context.repo, path);
  returnToScreen(context);
  context.message = succeeded ? "Press v to see what was added." : "lf could not be run.";
}

export function quit(context: Context): void {
  stopBackground(context);
  leaveScreen();
  process.exit(0);
}

export function moveCursor(context: Context, offset: number): void {
  context.cursor = Math.max(0, Math.min(context.cursor + offset, context.rows.length - 1));
}

export function askMoveToAnnex(context: Context, nodes: TreeNode[]): void {
  const files: TreeNode[] = [];
  for (const node of nodes) plainFiles(node, files);
  const problem = moveProblem(context.repo, files);
  if (problem !== null) {
    context.message = problem;
    return;
  }
  const question = `Move ${files.length} plain git files of ${describe(nodes)} to the annex? ` +
    "This commits the move. You push it afterwards with P.";
  ask(context, question, moveToAnnex, nodes);
}

export function askMoveToGit(context: Context, nodes: TreeNode[]): void {
  const files: TreeNode[] = [];
  for (const node of nodes) annexedFiles(node, files);
  const problem = moveProblem(context.repo, files);
  if (problem !== null) {
    context.message = problem;
    return;
  }
  const question = `Move ${files.length} annexed files of ${describe(nodes)} to plain git? ` +
    "Git keeps every version of them, and their content cannot be dropped. " +
    "This adds rules to .gitattributes and commits the move. You push it afterwards with P.";
  ask(context, question, moveToGit, nodes);
}

/** A push is about the whole repository, so it does not depend on the row under the cursor. */
export function askPush(context: Context): void {
  const ahead = commitsAhead(context.repo);
  const commits = ahead === null ? "your commits" : `${ahead} unpushed commit(s)`;
  const question = `Push to the server? This sends ${commits} and the content of annexed files which the server lacks.`;
  ask(context, question, push, []);
}

/** A pull is about everything which is checked out, so it does not depend on the cursor. */
export function askPull(context: Context): void {
  const missing = { files: 0, bytes: 0 };
  addMissing(context.root, missing);
  const question = "Pull the latest changes and download the content of everything which is checked out? " +
    `${missing.files} files (${formatSize(missing.bytes)}) are missing now, in addition to what is new on the server.`;
  ask(context, question, pull, []);
}

/** The number of log lines which fit on the screen, below the title and above the hint. */
export function logHeight(): number {
  return Math.max(1, (process.stdout.rows || 24) - 2);
}

/** Show the end of the log, where the most recent command is. */
export function openLog(context: Context): void {
  context.logLines = foldLog(readLog(), screenWidth());
  context.logTop = Math.max(0, context.logLines.length - logHeight());
  context.showLog = true;
}

export function scrollLog(context: Context, offset: number): void {
  const last = Math.max(0, context.logLines.length - logHeight());
  context.logTop = Math.max(0, Math.min(context.logTop + offset, last));
}

export function logKey(context: Context, key: string): void {
  if (key === "L" || key === "q" || key === "\x1b") context.showLog = false;
  else if (key === "j" || key === "\x1b[B") scrollLog(context, 1);
  else if (key === "k" || key === "\x1b[A") scrollLog(context, -1);
  else if (key === "\x1b[6~" || key === "\x04") scrollLog(context, logHeight());
  else if (key === "\x1b[5~" || key === "\x15") scrollLog(context, -logHeight());
  else if (key === "g") scrollLog(context, -context.logLines.length);
  else if (key === "G") scrollLog(context, context.logLines.length);
}

/** While the help window is open, the keys must not act on the list which it hides. */
export function helpKey(context: Context, key: string): void {
  if (key === "?" || key === "q" || key === "\x1b") context.showHelp = false;
}

/** The keys which act on the selected entries, or on the one under the cursor. */
export function entryKey(context: Context, key: string, nodes: TreeNode[]): void {
  const local: TreeNode[] = [];
  for (const node of nodes) {
    if (!node.onlyOnServer) local.push(node);
  }
  if (local.length === 0) {
    if (nodes.length > 0) context.message = "This is only on the server. Press p to pull it.";
    return;
  }
  if (key === "c") askCheckOut(context, local);
  else if (key === "d") askRemove(context, local);
  else if (key === "y") copyPaths(context, local);
  else if (key === "X") askMoveToAnnex(context, local);
  else if (key === "T") askMoveToGit(context, local);
}

export function browseKey(context: Context, key: string): void {
  const node = context.rows[context.cursor];
  context.message = "";
  if (key === "q") quit(context);
  else if (key === "j" || key === "\x1b[B") moveCursor(context, 1);
  else if (key === "k" || key === "\x1b[A") moveCursor(context, -1);
  else if (key === "\x1b[6~" || key === "\x04") moveCursor(context, 15);
  else if (key === "\x1b[5~" || key === "\x15") moveCursor(context, -15);
  else if (key === "G") moveCursor(context, context.rows.length);
  else if (key === "/") context.mode = "filter";
  else if (key === "?") context.showHelp = true;
  else if (key === "L") openLog(context);
  else if (key === "v") openChanges(context);
  else if (key === "H") openHealth(context);
  else if (key === "a") addFromFolder(context, node);
  else if (key === "P") askPush(context);
  else if (key === "p") askPull(context);
  else if (key === "u") context.selection.clear();
  else if (key === "\x1b") context.filter = "";
  else if (key === "r") reload(context);
  else if (key === "g") openLazygit(context);
  else if (key === "w") context.showDetails = !context.showDetails;
  else if (node && (key === "l" || key === "\r" || key === "\x1b[C")) openNode(context, node);
  else if (node && (key === "h" || key === "\x1b[D")) closeNode(context, node);
  else if (node && key === "e") editNode(context, node);
  else if (node && key === " ") toggleSelection(context, node);
  else if ("cdyXT".includes(key)) entryKey(context, key, targets(context.root, context.selection, node));
  if (context.mode === "filter") context.message = `/${context.filter}`;
  else if (key === "\x1b") updateRows(context);
}

export function filterKey(context: Context, key: string): void {
  if (key === "\r") context.mode = "browse";
  else if (key === "\x1b") {
    context.mode = "browse";
    context.filter = "";
  } else if (key === "\x7f") context.filter = [...context.filter].slice(0, -1).join("");
  else if (key >= " ") context.filter += key;
  context.message = context.filter || context.mode === "filter" ? `/${context.filter}` : "";
  context.cursor = 0;
  updateRows(context);
}

export function confirmKey(context: Context, key: string): void {
  context.mode = "browse";
  context.message = "Cancelled.";
  if (key === "y") perform(context, context.pendingAction!, context.pendingNodes);
}

/**
 * Keys which are typed quickly arrive in one piece, so we separate them. An escape sequence, such
 * as the one of an arrow key, counts as a single key.
 */
export function splitKeys(text: string): string[] {
  return text.match(/\x1b\[[0-9;]*[~A-Za-z]|[^]/gu) ?? [];
}

export function handleKey(context: Context, key: string): void {
  if (key === "\x03") quit(context);
  if (context.showHelp) helpKey(context, key);
  else if (context.showLog) logKey(context, key);
  else if (context.mode === "message") messageKey(context, key);
  else if (context.mode === "confirm") confirmKey(context, key);
  else if (context.mode === "filter") filterKey(context, key);
  else if (context.mode === "browse" && context.showHealth) healthKey(context, key);
  else if (context.mode === "browse" && context.showChanges) changesKey(context, key);
  else if (context.mode === "browse") browseKey(context, key);
  else {
    context.mode = "browse";
    returnToScreen(context);
  }
}

export function onKey(context: Context, data: Buffer): void {
  for (const key of splitKeys(data.toString("utf8"))) {
    try {
      handleKey(context, key);
    } catch (error) {
      showError(context, error);
      break;
    }
    // The keys which were typed before the output of a command was shown must not close it.
    if ((context.mode as Mode) === "pause") return;
  }
  render(context);
}

export function onResize(context: Context): void {
  // The lines of the log are folded to the width of the screen.
  if (context.showLog) {
    context.logLines = foldLog(readLog(), screenWidth());
    scrollLog(context, 0);
  }
  if (context.mode !== "pause") render(context);
}

export function main(): void {
  // git-annex gets confused when the work tree is reached through a symbolic link.
  const workTree = realpathSync(process.env.ANXVIEW_WORK_TREE ?? homedir());
  const gitDir = process.env.ANXVIEW_GIT_DIR ?? join(workTree, ".anx");
  const repo = new Repo(gitDir, workTree);
  if (!process.stdin.isTTY) throw new Error("The viewer needs to run in a terminal.");
  process.stdout.write("Reading the location record of git-annex…\n");
  const version = recordVersion(repo);
  const locations = loadLocations(repo);
  process.stdout.write("Reading the list of files…\n");
  const context = new Context(repo, loadTree(repo, locations), locations);
  context.locationsVersion = version;
  updateRows(context);
  process.on("uncaughtException", onFatalError);
  process.on("unhandledRejection", onFatalError);
  enterScreen();
  render(context);
  try {
    showIncoming(context);
  } catch (error) {
    showError(context, error);
  }
  void watchRefresh(context);
  render(context);
  process.stdin.on("data", onKey.bind(null, context));
  process.stdout.on("resize", onResize.bind(null, context));
}

if (import.meta.main) main();
