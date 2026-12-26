import { beforeAll, expect, test } from "bun:test";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changeRows, loadChanges } from "../src/changes";
import { Repo } from "../src/git";
import { moveToGit } from "../src/annex";
import { editFile, isLocked } from "../src/edit";
import { loadTree } from "../src/tree";
import { addSelection, marks, toggleSelection } from "../src/lfTool";
import { stagePaths, unstagePaths } from "../src/staging";
import { addedStorage, plannedStorage } from "../src/storage";
import type { Context } from "../src/main";

const base = realpathSync(mkdtempSync(join(tmpdir(), "anxview-add-")));
const repo = new Repo(join(base, ".git"), base);
// The commands of the tests must not be written into the real log of the user.
process.env.ANXVIEW_LOG = join(base, "log");
const rules = '* annex.largefiles=(include=*.rpp)or(include=*.pdf)\n';

beforeAll(function prepare(): void {
  const script = "git init -q -b main . && git annex init -q x && git add .gitattributes && git commit -qm initial";
  writeFileSync(join(base, ".gitattributes"), rules);
  const result = Bun.spawnSync(["sh", "-ec", script], { cwd: base });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  mkdirSync(join(base, "new folder"));
  for (const name of ["song.rpp", "notes [1].txt", "new folder/take.rpp"]) writeFileSync(join(base, name), name);
});

test("new files are marked with the storage which the rules give them", function marked() {
  expect([plannedStorage(repo, "song.rpp"), plannedStorage(repo, "notes [1].txt")]).toEqual(["annex", "git"]);
  const found = marks(repo, ["song.rpp", "notes [1].txt", "new folder", ".gitattributes"]);
  expect(found.get("song.rpp")).toContain("new → annex");
  expect(found.get("notes [1].txt")).toContain("new → git");
  expect(found.get("new folder")).toContain("new");
  expect(found.has(".gitattributes")).toBe(false);
});

test("adding follows the rules, and an override writes a line", function adds() {
  expect(addSelection(repo, ["song.rpp", "notes [1].txt"], null)).toBe("Added 2 file(s)");
  expect([addedStorage(repo, "song.rpp"), addedStorage(repo, "notes [1].txt")]).toEqual(["annex", "git"]);
  expect(addSelection(repo, ["song.rpp"], "git")).toBe("Stored in git: 1 file(s)");
  expect(addedStorage(repo, "song.rpp")).toBe("git");
  expect(readFileSync(join(base, ".gitattributes"), "utf8")).toBe(rules + '"/song.rpp" annex.largefiles=nothing\n');
  expect(addSelection(repo, ["song.rpp"], "annex")).toBe("Stored in annex: 1 file(s)");
  expect(addedStorage(repo, "song.rpp")).toBe("annex");
  // The rules already send it to the annex, so no line is needed.
  expect(readFileSync(join(base, ".gitattributes"), "utf8")).toBe(rules);
});

test("un-adding gives back the ordinary file, which stays listed and can be added again", function toggles() {
  const context = { repo, unadded: new Map(), changes: loadChanges(repo) } as unknown as Context;
  expect(unstagePaths(context, ["song.rpp", "notes [1].txt"])).toBe(null);
  expect(lstatSync(join(base, "song.rpp")).isFile()).toBe(true);
  expect(readFileSync(join(base, "song.rpp"), "utf8")).toBe("song.rpp");
  const changes = loadChanges(repo);
  changes.unadded = [...context.unadded.keys()];
  const statuses: string[] = [];
  for (const row of changeRows(changes)) if (row.kind === "file") statuses.push(row.status);
  expect(statuses).toEqual(["??", "??"]);
  expect(stagePaths(context, ["song.rpp", "notes [1].txt"])).toBe(null);
  expect([addedStorage(repo, "song.rpp"), addedStorage(repo, "notes [1].txt"), context.unadded.size]).toEqual(["annex", "git", 0]);
});

test("one key adds a folder, and the same key un-adds it", function oneKey() {
  expect(toggleSelection(repo, ["new folder"])).toBe("Added 1 file(s)");
  expect(toggleSelection(repo, ["new folder"])).toBe("Un-added 1 file(s)");
  expect(lstatSync(join(base, "new folder/take.rpp")).isFile()).toBe(true);
  expect(toggleSelection(repo, [".gitattributes"])).toContain("nothing to add");
});

test("a new file outside of the sparse checkout can move between annex and git", function outside() {
  const script = "mkdir -p admin projects && echo a > admin/a.txt && echo b > projects/b.txt && " +
    "git add admin projects/b.txt && git commit -qm folders && git sparse-checkout set --cone admin && " +
    "mkdir -p projects && echo text > projects/test.md";
  expect(Bun.spawnSync(["sh", "-ec", script], { cwd: base }).exitCode).toBe(0);
  for (const storage of ["annex", "git", "annex", "git"] as const) {
    expect(addSelection(repo, ["projects/test.md"], storage)).toBe(`Stored in ${storage}: 1 file(s)`);
    expect(addedStorage(repo, "projects/test.md")).toBe(storage);
    expect(lstatSync(join(base, "projects/test.md")).isSymbolicLink()).toBe(storage === "annex");
  }
  expect(toggleSelection(repo, ["projects/test.md"])).toBe("Un-added 1 file(s)");
  expect(readFileSync(join(base, "projects/test.md"), "utf8")).toBe("text\n");
});

test("committed files outside of the sparse checkout can be edited and moved", function committed() {
  const script = "git config core.editor true && git commit -qm test";
  expect(addSelection(repo, ["projects/test.md"], "annex")).toBe("Stored in annex: 1 file(s)");
  expect(Bun.spawnSync(["sh", "-ec", script], { cwd: base }).exitCode).toBe(0);
  delete process.env.GIT_EDITOR;
  expect(editFile(repo, "projects/test.md")).toBe(null);
  expect([isLocked(join(base, "projects/test.md")), loadChanges(repo).staged.size]).toEqual([true, 0]);
  const node = loadTree(repo).children!.get("projects")!.children!.get("test.md")!;
  expect(moveToGit(repo, [node])).toBe(true);
  expect(addedStorage(repo, "projects/test.md")).toBe("git");
  expect(readFileSync(join(base, "projects/test.md"), "utf8")).toBe("text\n");
});
