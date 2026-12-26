import { beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkOut, drop, pull, sparseFolders, uncheck } from "../src/actions";
import { Repo } from "../src/git";
import { loadLocations, Summary, summarize } from "../src/locations";
import { loadTree, type TreeNode } from "../src/tree";

const base = realpathSync(mkdtempSync(join(tmpdir(), "anxview-")));
const server = join(base, "server");
const client = join(base, "client");
const repo = new Repo(join(client, ".git"), client);

function shell(folder: string, script: string): void {
  const result = Bun.spawnSync(["sh", "-ec", script], { cwd: folder, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
}

function find(path: string): TreeNode {
  let node = loadTree(repo);
  for (const name of path.split("/")) node = node.children!.get(name)!;
  return node;
}

beforeAll(function prepare(): void {
  mkdirSync(join(server, "music/scores"), { recursive: true });
  mkdirSync(join(server, "photos"), { recursive: true });
  mkdirSync(join(server, "docs"), { recursive: true });
  writeFileSync(join(server, "docs/one.pdf"), "c".repeat(100));
  writeFileSync(join(server, "docs/two.pdf"), "d".repeat(100));
  writeFileSync(join(server, "music/scores/étude one.pdf"), "a".repeat(2000));
  writeFileSync(join(server, "photos/cat.jpg"), "b".repeat(3000));
  shell(server, "git init -q -b main && git annex init -q server && git annex add -q . && git commit -qm initial");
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
  expect(checkOut(repo, find("music/scores"))).toBe(true);
  const node = find("music/scores");
  expect([node.filesCheckedOut, node.filesHere]).toEqual([1, 0]);
});

test("pulling checks out and downloads, and dropping removes the content", function pullsAndDrops() {
  expect(pull(repo, find("photos/cat.jpg"))).toBe(true);
  expect(find("photos").filesHere).toBe(1);
  expect(drop(repo, find("photos"))).toBe(true);
  expect(find("photos").filesHere).toBe(0);
});

test("removing a folder from the checkout keeps the other folders", function unchecks() {
  expect(uncheck(repo, find("photos"))).toBe(true);
  expect(sparseFolders(repo)).toEqual(["music/scores"]);
  expect(find("photos").filesCheckedOut).toBe(0);
});

test("the details count the copies on each machine", function countsCopies() {
  const before = new Summary();
  summarize(before, loadLocations(repo), find("photos"));
  expect([before.annexed.files, before.machines.size, before.oneCopy.files]).toEqual([1, 1, 1]);
  expect(pull(repo, find("photos"))).toBe(true);
  const after = new Summary();
  summarize(after, loadLocations(repo), find("photos"));
  expect([after.machines.size, after.oneCopy.files]).toEqual([2, 0]);
});

test("a single file can be checked out, survives a folder change, and can be removed", function singleFile() {
  expect(checkOut(repo, find("docs/one.pdf"))).toBe(true);
  expect([find("docs").filesCheckedOut, sparseFolders(repo).includes("docs")]).toEqual([1, false]);
  expect(checkOut(repo, find("photos"))).toBe(true);
  expect(find("docs/one.pdf").filesCheckedOut).toBe(1);
  expect(uncheck(repo, find("docs/one.pdf"))).toBe(true);
  expect(find("docs").filesCheckedOut).toBe(0);
});

test("a plain git file can be checked out and removed on its own", function plainFile() {
  const before = find("notes/todo.txt");
  expect([before.filesAnnexed, before.bytes, before.filesCheckedOut]).toEqual([0, 12, 0]);
  expect(checkOut(repo, before)).toBe(true);
  expect(find("notes/todo.txt").filesHere).toBe(1);
  expect(uncheck(repo, find("notes/todo.txt"))).toBe(true);
  expect(find("notes/todo.txt").filesCheckedOut).toBe(0);
  expect(find("photos").filesAnnexed).toBe(1);
});
