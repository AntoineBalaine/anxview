import { beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkOut, drop, pull, sparseFolders, uncheck } from "../src/actions";
import { Repo } from "../src/git";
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
  writeFileSync(join(server, "music/scores/étude one.pdf"), "a".repeat(2000));
  writeFileSync(join(server, "photos/cat.jpg"), "b".repeat(3000));
  shell(server, "git init -q -b main && git annex init -q server && git annex add -q . && git commit -qm initial");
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
