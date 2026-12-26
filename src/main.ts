import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { checkOut, coveringFolder, drop, pull, sparseFolders, uncheck, uncheckProblem } from "./actions";
import { Repo, runVisible } from "./git";
import { formatSize, render } from "./render";
import { collectRows, loadTree, TreeNode } from "./tree";

export type Mode = "browse" | "filter" | "confirm" | "pause";
export type Action = (repo: Repo, node: TreeNode) => boolean;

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
  mode: Mode = "browse";
  pendingAction: Action | null = null;
  pendingNode: TreeNode | null = null;

  constructor(repo: Repo, root: TreeNode) {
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

/** Read the repository again, while keeping the cursor on the same path. */
export function reload(context: Context): void {
  const path = context.rows[context.cursor]?.path;
  context.root = loadTree(context.repo);
  updateRows(context);
  for (let index = 0; index < context.rows.length; index++) {
    if (context.rows[index]!.path === path) context.cursor = index;
  }
}

export function enterScreen(): void {
  process.stdin.setRawMode(true);
  process.stdout.write("\x1b[?1049h\x1b[?25l\x1b[?7l");
}

export function leaveScreen(): void {
  process.stdin.setRawMode(false);
  process.stdout.write("\x1b[?7h\x1b[?25h\x1b[?1049l");
}

/** Run an action outside of the full screen view, so that the user can read its output. */
export function perform(context: Context, action: Action, node: TreeNode): void {
  leaveScreen();
  const succeeded = action(context.repo, node);
  process.stdout.write(`\n${succeeded ? "Done." : "The command failed."} Press any key to go back.\n`);
  process.stdin.setRawMode(true);
  context.message = succeeded ? "Done." : "The last command failed.";
  context.mode = "pause";
}

export function ask(context: Context, question: string, action: Action, node: TreeNode): void {
  context.message = `${question} (y/n)`;
  context.pendingAction = action;
  context.pendingNode = node;
  context.mode = "confirm";
}

export function describe(node: TreeNode): string {
  return `"${node.path}" (${node.files} files, ${formatSize(node.bytes)})`;
}

export function toggleCheckOut(context: Context, node: TreeNode): void {
  const folders = sparseFolders(context.repo);
  if (coveringFolder(folders, node.path) === null) {
    ask(context, `Check out ${describe(node)}?`, checkOut, node);
    return;
  }
  const problem = uncheckProblem(folders, node);
  if (problem !== null) {
    context.message = problem;
    return;
  }
  ask(context, `Drop the content of ${describe(node)} and remove it from the checkout?`, uncheck, node);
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
  leaveScreen();
  runVisible(context.repo, ["lazygit"]);
  enterScreen();
  reload(context);
}

export function quit(): void {
  leaveScreen();
  process.exit(0);
}

export function moveCursor(context: Context, offset: number): void {
  context.cursor = Math.max(0, Math.min(context.cursor + offset, context.rows.length - 1));
}

export function browseKey(context: Context, key: string): void {
  const node = context.rows[context.cursor];
  context.message = "";
  if (key === "q") quit();
  else if (key === "j" || key === "\x1b[B") moveCursor(context, 1);
  else if (key === "k" || key === "\x1b[A") moveCursor(context, -1);
  else if (key === "\x1b[6~" || key === "\x04") moveCursor(context, 15);
  else if (key === "\x1b[5~" || key === "\x15") moveCursor(context, -15);
  else if (key === "/") context.mode = "filter";
  else if (key === "\x1b") context.filter = "";
  else if (key === "r") reload(context);
  else if (key === "g") openLazygit(context);
  else if (node && (key === "l" || key === "\r" || key === "\x1b[C")) openNode(context, node);
  else if (node && (key === "h" || key === "\x1b[D")) closeNode(context, node);
  else if (node && key === " ") toggleCheckOut(context, node);
  else if (node && key === "p") ask(context, `Pull ${describe(node)}?`, pull, node);
  else if (node && key === "d") ask(context, `Drop the content of ${describe(node)}?`, drop, node);
  if (context.mode === "filter") context.message = `/${context.filter}`;
  else if (key === "\x1b") updateRows(context);
}

export function filterKey(context: Context, key: string): void {
  if (key === "\r") context.mode = "browse";
  else if (key === "\x1b") {
    context.mode = "browse";
    context.filter = "";
  } else if (key === "\x7f") context.filter = context.filter.slice(0, -1);
  else if (key >= " ") context.filter += key;
  context.message = context.filter || context.mode === "filter" ? `/${context.filter}` : "";
  context.cursor = 0;
  updateRows(context);
}

export function confirmKey(context: Context, key: string): void {
  context.mode = "browse";
  context.message = "Cancelled.";
  if (key === "y") perform(context, context.pendingAction!, context.pendingNode!);
}

export function onKey(context: Context, data: Buffer): void {
  const key = data.toString("utf8");
  if (key === "\x03") quit();
  if (context.mode === "browse") browseKey(context, key);
  else if (context.mode === "filter") filterKey(context, key);
  else if (context.mode === "confirm") confirmKey(context, key);
  else {
    context.mode = "browse";
    enterScreen();
    reload(context);
  }
  // While the output of a command is shown, we must not draw over it.
  if ((context.mode as Mode) !== "pause") render(context);
}

export function onResize(context: Context): void {
  if (context.mode !== "pause") render(context);
}

export function main(): void {
  // git-annex gets confused when the work tree is reached through a symbolic link.
  const workTree = realpathSync(process.env.ANXVIEW_WORK_TREE ?? homedir());
  const gitDir = process.env.ANXVIEW_GIT_DIR ?? join(workTree, ".anx");
  const repo = new Repo(gitDir, workTree);
  if (!process.stdin.isTTY) throw new Error("The viewer needs to run in a terminal.");
  process.stdout.write("Loading the tank…\n");
  const context = new Context(repo, loadTree(repo));
  updateRows(context);
  enterScreen();
  render(context);
  process.stdin.on("data", onKey.bind(null, context));
  process.stdout.on("resize", onResize.bind(null, context));
}

if (import.meta.main) main();
