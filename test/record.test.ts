import { beforeAll, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Repo } from "../src/git";
import { loadLocations } from "../src/locations";
import { loadTree, type TreeNode } from "../src/tree";

const base = realpathSync(mkdtempSync(join(tmpdir(), "anxview-record-")));
const repo = new Repo(join(base, ".git"), base);

function shell(script: string): void {
  const result = Bun.spawnSync(["sh", "-ec", script], { cwd: base, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
}

function here(root: TreeNode, name: string): number {
  return root.children!.get(name)!.filesHere;
}

beforeAll(function prepare(): void {
  writeFileSync(join(base, ".gitattributes"), "* annex.largefiles=include=*.pdf\n");
  shell("git init -q -b main . && git annex init -q x && echo one > a.pdf && echo two > b.pdf && " +
    "echo plain > c.txt && git annex add -q a.pdf b.pdf && git add . && git commit -qm initial");
});

test("the record gives the same answers as the disk", function same() {
  // Without another copy, git-annex only drops with --force.
  shell("git annex drop -q --force b.pdf");
  const recorded = loadTree(repo, loadLocations(repo));
  const inspected = loadTree(repo);
  for (const name of ["a.pdf", "b.pdf", "c.txt"]) expect(here(recorded, name)).toBe(here(inspected, name));
  expect([here(recorded, "a.pdf"), here(recorded, "b.pdf"), recorded.bytes]).toEqual([1, 0, inspected.bytes]);
});

test("a file which was just added is found in the journal", function journal() {
  writeFileSync(join(base, "new_file.pdf"), "three\n");
  shell("git add new_file.pdf");
  expect(here(loadTree(repo, loadLocations(repo)), "new_file.pdf")).toBe(1);
});

test("a deleted file is looked up on the disk", function deleted() {
  rmSync(join(base, "c.txt"));
  expect(here(loadTree(repo, loadLocations(repo)), "c.txt")).toBe(0);
});
