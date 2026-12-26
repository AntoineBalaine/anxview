import { beforeAll, expect, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { uncheck } from "../src/actions";
import { moveProblem, moveToAnnex, moveToGit, plainFiles } from "../src/annex";
import { changeRows, loadChanges, sameRow, type ChangeRow } from "../src/changes";
import { Repo } from "../src/git";
import { toggleSelection } from "../src/lfTool";
import { loadTree, type TreeNode } from "../src/tree";

// The git directory has another name than ".git", as the one of the tank does.
const base = realpathSync(mkdtempSync(join(tmpdir(), "anxview-review-")));
const work = join(base, "home");
const repo = new Repo(join(work, ".anx"), work);
// The commands of the tests must not be written into the real log of the user.
process.env.ANXVIEW_LOG = join(base, "log");
const rules = "* annex.largefiles=(include=*.pdf)\n\n# a comment\n";

function shell(script: string): string {
  const result = Bun.spawnSync(["sh", "-ec", script], { cwd: work, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString();
}

function find(path: string): TreeNode {
  let node = loadTree(repo);
  for (const name of path.split("/")) node = node.children!.get(name)!;
  return node;
}

function fileRows(): ChangeRow[] {
  const rows: ChangeRow[] = [];
  for (const row of changeRows(loadChanges(repo))) {
    if (row.kind === "file") rows.push(row);
  }
  return rows;
}

beforeAll(function prepare(): void {
  Bun.spawnSync(["mkdir", "-p", work]);
  writeFileSync(join(work, ".gitattributes"), rules);
  shell("git init -q -b main . && mv .git .anx && ln -s .anx .git && git annex init -q x && " +
    "mkdir -p music/scores music/other a b && echo pdf > a/doc.pdf && echo one > a/README.md && echo two > b/README.md && " +
    "echo top > music/top.pdf && echo score > music/scores/s.pdf && echo keep > music/other/k.txt && " +
    "git add .gitattributes a/README.md b/README.md music/other && git annex add -q a/doc.pdf music/top.pdf music/scores && " +
    "git commit -qm initial");
});

test("an unlocked annexed file is still annexed, and can be moved to git", function unlocked() {
  shell("git annex unlock -q a/doc.pdf && git commit -qm unlock");
  const node = find("a/doc.pdf");
  expect([node.key !== null, node.filesHere, plainFiles(find("a")).length]).toEqual([true, 1, 1]);
});

test("a failed move to the annex is undone", function failed() {
  writeFileSync(join(work, ".anx/hooks/pre-commit"), "#!/bin/sh\nexit 1\n");
  chmodSync(join(work, ".anx/hooks/pre-commit"), 0o755);
  expect(moveToAnnex(repo, [find("b")])).toBe(false);
  rmSync(join(work, ".anx/hooks/pre-commit"));
  expect(lstatSync(join(work, "b/README.md")).isFile()).toBe(true);
  expect(shell("git status --porcelain --untracked-files=no")).toBe("");
  expect(readFileSync(join(work, ".gitattributes"), "utf8")).toBe(rules);
});

test("a move waits for other edits of the rules, and keeps their blank lines", function rulesAreKept() {
  writeFileSync(join(work, ".gitattributes"), rules + "extra\n");
  expect(moveProblem(repo, plainFiles(find("b")))).toContain(".gitattributes");
  writeFileSync(join(work, ".gitattributes"), rules);
  expect(moveToAnnex(repo, [find("b")])).toBe(true);
  expect(moveToGit(repo, [find("b")])).toBe(true);
  expect(readFileSync(join(work, ".gitattributes"), "utf8")).toStartWith(rules);
});

test("a row is recognised by its path, and not by its name", function sameName() {
  writeFileSync(join(work, "a/README.md"), "changed\n");
  writeFileSync(join(work, "b/README.md"), "changed\n");
  const rows = fileRows();
  expect([rows[0]!.text, sameRow(rows[0]!, rows[1]!), sameRow(rows[0]!, fileRows()[0]!)]).toEqual([rows[1]!.text, false, true]);
  shell("git checkout -q -- a b");
});

test("removing a folder refuses changed files, and drops the files above it too", function removes() {
  // A second repository holds the other copy, without which git-annex would refuse to drop.
  shell("git annex merge -q && git clone -q . ../copy && cd ../copy && git annex init -q copy && git annex get -q . && " +
    "cd ../home && git remote add copy ../copy && git fetch -q copy && git sparse-checkout set --cone music/scores");
  const folder = find("music/scores");
  writeFileSync(join(work, "music/other-file"), "draft");
  shell("git annex unlock -q music/scores/s.pdf && echo edited > music/scores/s.pdf");
  expect(uncheck(repo, [folder])).toBe(false);
  expect(readFileSync(join(work, "music/scores/s.pdf"), "utf8")).toBe("edited\n");
  shell("git checkout -q HEAD -- music/scores/s.pdf");
  expect(uncheck(repo, [find("music/scores")])).toBe(true);
  expect([existsSync(join(work, "music/top.pdf")), existsSync(join(work, "music/other-file"))]).toEqual([false, true]);
  // The file above the folder has lost its content too, so nothing is left hidden on the disk.
  expect(shell("git annex find --in=here music")).toBe("");
});

test("a conflict is not taken for a new file", function conflict() {
  shell("git sparse-checkout disable && git checkout -q -b side && echo left > c.txt && git add c.txt && git commit -qm left && " +
    "git checkout -q main && echo right > c.txt && git add c.txt && git commit -qm right && (git merge -q side || true)");
  expect(toggleSelection(repo, ["c.txt"])).toContain("Conflicts");
  expect(shell("git status --porcelain --untracked-files=no")).toContain("AA c.txt");
});
