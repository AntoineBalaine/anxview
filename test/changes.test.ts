import { beforeAll, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyChanges, changeRows, commit, loadChanges, rowDiff, stage, unstage, type ChangeRow } from "../src/changes";
import { editFile, isLocked } from "../src/edit";
import { Repo } from "../src/git";
import { loadTree } from "../src/tree";

const base = realpathSync(mkdtempSync(join(tmpdir(), "anxview-changes-")));
const client = join(base, "client");
const repo = new Repo(join(client, ".git"), client);
process.env.ANXVIEW_LOG = join(base, "log");
// This variable would take priority over the editor which the tests configure.
delete process.env.GIT_EDITOR;

function shell(folder: string, script: string): string {
  const result = Bun.spawnSync(["sh", "-ec", script], { cwd: folder, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString();
}

function fileRow(path: string): ChangeRow {
  for (const row of changeRows(loadChanges(repo))) {
    if (row.kind === "file" && row.paths[0] === path) return row;
  }
  throw new Error(`no row for ${path}`);
}

beforeAll(function prepare(): void {
  shell(base, "git init -q -b main server && cd server && git annex init -q s && mkdir docs && " +
    "printf '* annex.largefiles=include=*.rpp\\n' > .gitattributes && printf 'TEMPO 120\\n' > docs/song.rpp && " +
    "echo hello > docs/note.txt && git add .gitattributes docs/note.txt && git annex add -q docs/song.rpp && git commit -qm initial && cd .. && git clone -q server client");
  shell(client, "git annex init -q c && git annex get -q . && git annex unlock -q docs/song.rpp");
  writeFileSync(join(client, "docs/song.rpp"), "TEMPO 140\n");
  writeFileSync(join(client, "docs/note.txt"), "goodbye\n");
  writeFileSync(join(client, "docs/draft.txt"), "not ready\n");
});

test("modified files are listed with their changed lines, and drafts are not", function lists() {
  const changes = loadChanges(repo);
  expect([...changes.modified.keys()].sort()).toEqual(["docs/note.txt", "docs/song.rpp"]);
  expect(rowDiff(repo, fileRow("docs/note.txt"))).toContain("+goodbye");
  // The annexed file shows its content, and not the name of its key.
  expect(rowDiff(repo, fileRow("docs/song.rpp"))).toContain("+TEMPO 140");
});

test("staging and unstaging move a file between the sections", function stages() {
  expect(stage(repo, ["docs/song.rpp"])).toBe(null);
  expect([...loadChanges(repo).staged.keys()]).toEqual(["docs/song.rpp"]);
  expect(rowDiff(repo, fileRow("docs/song.rpp"))).toContain("+TEMPO 140");
  // The staged file stays at the same place in the list.
  expect([fileRow("docs/song.rpp").staged, fileRow("docs/note.txt").staged]).toEqual(["all", "none"]);
  expect(unstage(repo, ["docs/song.rpp"])).toBe(null);
  expect(loadChanges(repo).staged.size).toBe(0);
});

test("a commit takes only what is staged, and is marked as not pushed", function commits() {
  expect(stage(repo, ["docs/song.rpp"])).toBe(null);
  expect(commit("faster", repo)).toBe(true);
  const changes = loadChanges(repo);
  expect([changes.commits.length, [...changes.modified.keys()]]).toEqual([1, ["docs/note.txt"]]);
  expect(shell(client, "git show HEAD:docs/song.rpp")).toContain("annex/objects");
  const root = loadTree(repo);
  applyChanges(root, changes);
  expect(root.children!.get("docs")!.changes).toEqual({ M: 1, "↑": 1 });
});

test("editing a locked file unlocks it, and locks it again when nothing changed", function edits() {
  shell(client, "echo lyrics > docs/words.rpp && git annex add -q docs/words.rpp && git commit -qm words");
  const file = join(client, "docs/words.rpp");
  shell(client, "git config core.editor true");
  expect(editFile(repo, "docs/words.rpp")).toBe(null);
  expect([isLocked(file), loadChanges(repo).staged.has("docs/words.rpp")]).toEqual([true, false]);
  shell(client, `git config core.editor "sh -c 'echo verse >> \\"\\$0\\"'"`);
  expect(editFile(repo, "docs/words.rpp")).toBe(null);
  expect(isLocked(file)).toBe(false);
  expect(rowDiff(repo, fileRow("docs/words.rpp"))).toContain("+verse");
});
