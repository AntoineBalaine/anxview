import { beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commitsAhead, moveToAnnex, moveToGit, push } from "../src/annex";
import { readLog } from "../src/log";
import { checkOut, pull, sparseFolders, uncheck } from "../src/actions";
import { Repo } from "../src/git";
import { loadLocations, Summary, summarize } from "../src/locations";
import { applyIncoming, IncomingFile, incomingChanges } from "../src/incoming";
import { splitKeys } from "../src/main";
import { targets } from "../src/selection";
import { refresh } from "../src/refresh";
import { loadTree, type TreeNode } from "../src/tree";

const base = realpathSync(mkdtempSync(join(tmpdir(), "anxview-")));
const server = join(base, "server");
const client = join(base, "client");
const repo = new Repo(join(client, ".git"), client);
// The commands of the tests must not be written into the real log of the user.
process.env.ANXVIEW_LOG = join(base, "log");

function shell(folder: string, script: string): void {
  const result = Bun.spawnSync(["sh", "-ec", script], { cwd: folder, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
}

function find(path: string): TreeNode {
  let node = loadTree(repo);
  for (const name of path.split("/")) node = node.children!.get(name)!;
  return node;
}

/** Check out a path and get its content, which the tests need in order to set the scene. */
function download(node: TreeNode): boolean {
  if (!checkOut(repo, [node])) return false;
  return Bun.spawnSync(["git", "annex", "get", "--", node.path], { cwd: client }).exitCode === 0;
}

beforeAll(function prepare(): void {
  mkdirSync(join(server, "music/scores"), { recursive: true });
  mkdirSync(join(server, "photos"), { recursive: true });
  mkdirSync(join(server, "docs"), { recursive: true });
  writeFileSync(join(server, "docs/one.pdf"), "c".repeat(100));
  writeFileSync(join(server, "docs/two.pdf"), "d".repeat(100));
  writeFileSync(join(server, "music/scores/étude one.pdf"), "a".repeat(2000));
  writeFileSync(join(server, "photos/cat.jpg"), "b".repeat(3000));
  shell(server, "git init -q -b main && git annex init -q server && git config receive.denyCurrentBranch updateInstead && git annex add -q . && git commit -qm initial");
  mkdirSync(join(server, "notes"));
  writeFileSync(join(server, "notes/todo.txt"), "buy strings\n");
  shell(server, "git add notes && git commit -qm notes");
  shell(base, "git clone -q server client");
  shell(client, "git annex init -q client && git sparse-checkout init --cone");
});

test("a file which is not checked out has a size but no content", function notCheckedOut() {
  const node = find("photos/cat.jpg");
  expect([node.filesCheckedOut, node.filesHere, node.bytes]).toEqual([0, 0, 3000]);
});

test("checking out creates the link without the content", function checksOut() {
  expect(checkOut(repo, [find("music/scores")])).toBe(true);
  const node = find("music/scores");
  expect([node.filesCheckedOut, node.filesHere]).toEqual([1, 0]);
});

test("pulling checks out and downloads, and dropping removes the content", function pullsAndDrops() {
  expect(download( find("photos/cat.jpg"))).toBe(true);
  expect(find("photos").filesHere).toBe(1);
  shell(client, "git annex drop -q photos");
  expect(find("photos").filesHere).toBe(0);
});

test("removing a folder from the checkout keeps the other folders", function unchecks() {
  expect(uncheck(repo, [find("photos")])).toBe(true);
  expect(sparseFolders(repo)).toEqual(["music/scores"]);
  expect(find("photos").filesCheckedOut).toBe(0);
});

test("the details count the copies on each machine", function countsCopies() {
  const before = new Summary();
  summarize(before, loadLocations(repo), find("photos"));
  expect([before.annexed.files, before.machines.size, before.oneCopy.files]).toEqual([1, 1, 1]);
  expect(download( find("photos"))).toBe(true);
  const after = new Summary();
  summarize(after, loadLocations(repo), find("photos"));
  expect([after.machines.size, after.oneCopy.files]).toEqual([2, 0]);
});

test("a single file can be checked out, survives a folder change, and can be removed", function singleFile() {
  expect(checkOut(repo, [find("docs/one.pdf")])).toBe(true);
  expect([find("docs").filesCheckedOut, sparseFolders(repo).includes("docs")]).toEqual([1, false]);
  expect(checkOut(repo, [find("photos")])).toBe(true);
  expect(find("docs/one.pdf").filesCheckedOut).toBe(1);
  expect(uncheck(repo, [find("docs/one.pdf")])).toBe(true);
  expect(find("docs").filesCheckedOut).toBe(0);
});

test("a plain git file can be checked out and removed on its own", function plainFile() {
  const before = find("notes/todo.txt");
  expect([before.filesAnnexed, before.bytes, before.filesCheckedOut]).toEqual([0, 12, 0]);
  expect(checkOut(repo, [before])).toBe(true);
  expect(find("notes/todo.txt").filesHere).toBe(1);
  expect(uncheck(repo, [find("notes/todo.txt")])).toBe(true);
  expect(find("notes/todo.txt").filesCheckedOut).toBe(0);
  expect(find("photos").filesAnnexed).toBe(1);
});

test("plain git files move to the annex without a push, and drafts are left alone", function movesToAnnex() {
  expect(checkOut(repo, [find("notes/todo.txt")])).toBe(true);
  writeFileSync(join(client, "notes/draft.txt"), "not ready\n");
  expect(moveToAnnex(repo, [find("notes")])).toBe(true);
  expect(find("notes").filesAnnexed).toBe(1);
  shell(client, "test -L notes/todo.txt && ! git ls-files --error-unmatch notes/draft.txt 2>/dev/null");
  shell(server, "git show HEAD:notes/todo.txt | grep -q 'buy strings'");
  expect(readLog().join("\n")).not.toContain("git annex push");
});

test("annexed files move to plain git, and stay there when they are edited", function movesToGit() {
  writeFileSync(join(server, "docs/odd [1] name.pdf"), "e".repeat(50));
  shell(server, "git annex add -q docs && git commit -qm odd");
  shell(client, "git pull -q --no-rebase --no-edit");
  expect(download( find("docs"))).toBe(true);
  expect(moveToGit(repo, [find("docs")])).toBe(true);
  expect(find("docs").filesAnnexed).toBe(0);
  shell(client, "for f in docs/*; do echo new > \"$f\"; done && git add docs && git commit -qm edit");
  expect(find("docs").filesAnnexed).toBe(0);
});

test("a push sends the commits and the annexed content", function pushes() {
  writeFileSync(join(client, "docs/new.pdf"), "f".repeat(70));
  shell(client, "git annex add -q --force-large docs/new.pdf && git commit -qm new");
  expect(commitsAhead(repo)! > 0).toBe(true);
  expect(push(repo)).toBe(true);
  expect(commitsAhead(repo)).toBe(0);
  shell(server, "git annex find docs/new.pdf | grep -q new.pdf");
});

test("a push which the server refuses is reported as a failure", function refusedPush() {
  shell(server, "echo changed on the server >> docs/two.pdf");
  shell(client, "echo changed here >> docs/two.pdf && git commit -qam client");
  expect(push(repo)).toBe(false);
  expect(readLog().join("\n")).toContain("so the server most likely has uncommitted changes");
});

test("a push to a server which has newer commits says to pull first", function behindPush() {
  shell(server, "git checkout -q -- . && echo note > newer.txt && git -c annex.largefiles=nothing add newer.txt && git commit -qm newer");
  expect(push(repo)).toBe(false);
  expect(readLog().join("\n")).toContain("Press p to pull them");
});

test("a fetch marks the news of the server without changing files, and pull gets them", function incoming() {
  shell(server, "git checkout -q -- . && echo fresh > docs/fresh.pdf && git annex add -q docs/fresh.pdf && git commit -qm fresh");
  shell(client, "git reset -q --hard @{upstream}");
  shell(server, "echo more > docs/later.pdf && git annex add -q docs/later.pdf && git commit -qm later");
  refresh(repo);
  const root = loadTree(repo);
  applyIncoming(root, incomingChanges(repo));
  const later = root.children!.get("docs")!.children!.get("later.pdf")!;
  expect([later.incoming, later.onlyOnServer, later.files]).toEqual(["new", true, 0]);
  // The blobs were fetched in the background, so the size of the annexed file is known.
  expect([later.serverAnnexed, later.bytes, later.serverUnknownSize]).toEqual([1, 5, false]);
  expect(existsSync(join(client, "docs/later.pdf"))).toBe(false);
  // The pull follows the checkout, so a folder which is not checked out is not downloaded.
  expect(pull(repo)).toBe(true);
  expect(find("docs/later.pdf").filesHere).toBe(1);
});

test("actions apply to all the selected entries at once", function selection() {
  const selected = new Set(["photos", "photos/cat.jpg", "docs/one.pdf"]);
  const root = loadTree(repo);
  const names: string[] = [];
  for (const node of targets(root, selected, undefined)) names.push(node.path);
  expect(names).toEqual(["photos", "docs/one.pdf"]);
  expect(uncheck(repo, [find("docs")])).toBe(true);
  expect(uncheck(repo, [find("photos")])).toBe(true);
  expect(checkOut(repo, [find("photos"), find("docs/two.pdf"), find("docs/one.pdf")])).toBe(true);
  expect([find("photos").filesCheckedOut, find("docs").filesCheckedOut]).toEqual([1, 2]);
  expect(uncheck(repo, [find("photos"), find("docs/one.pdf")])).toBe(true);
  expect([find("photos").filesCheckedOut, find("docs").filesCheckedOut]).toEqual([0, 1]);
});

test("keys which arrive together are separated", function manyKeys() {
  expect(splitKeys("jj \x1b[Bk\x1b")).toEqual(["j", "j", " ", "\x1b[B", "k", "\x1b"]);
});

test("a change outside of the checkout is not marked", function notMarked() {
  const root = loadTree(repo);
  const changes = new Map([["elsewhere/new.pdf", new IncomingFile("new", "120000", "")]]);
  applyIncoming(root, changes);
  const folder = root.children!.get("elsewhere")!;
  expect([root.incomingCount, folder.incomingCount, folder.onlyOnServer]).toEqual([0, 0, true]);
});
