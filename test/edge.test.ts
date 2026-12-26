import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkOut, isSparse, sparseFolders, uncheck } from "../src/actions";
import { moveToAnnex, moveToGit } from "../src/annex";
import { changeRows, loadChanges, rowDiff } from "../src/changes";
import { foldLog } from "../src/details";
import { Repo, runInteractive, runQuietly } from "../src/git";
import { applyIncoming, incomingChanges } from "../src/incoming";
import { addSelection, marks, toggleSelection } from "../src/lfTool";
import { loadLocations } from "../src/locations";
import { readLog } from "../src/log";
import { Context, isGroupRunning, onKey, perform, removalQuestion, returnToScreen, startRefresh, stopRefresh, updateRows } from "../src/main";
import { quietSshCommand } from "../src/refresh";
import { fit } from "../src/render";
import { findNode } from "../src/selection";
import { stagePaths } from "../src/staging";
import { addedStorage, plannedStorage, unaddFiles } from "../src/storage";
import { annexKey, annexSize, loadTree, type TreeNode } from "../src/tree";

const base = realpathSync(mkdtempSync(join(tmpdir(), "anxview-edge-")));
// The commands of the tests must not be written into the real log of the user.
process.env.ANXVIEW_LOG = join(base, "log");

function shell(folder: string, script: string): string {
  const result = Bun.spawnSync(["sh", "-ec", script], { cwd: folder, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString();
}

/** Create a repository of its own for one test, and run a script in it. */
function create(script: string, rules = "* annex.largefiles=include=*.pdf\n"): Repo {
  const folder = mkdtempSync(join(base, "repo-"));
  writeFileSync(join(folder, ".gitattributes"), rules);
  shell(folder, `git init -q -b main . && git annex init -q x && git add . && git commit -qm initial\n${script}`);
  return new Repo(join(folder, ".git"), folder);
}

function find(repo: Repo, path: string): TreeNode {
  return findNode(loadTree(repo), path)!;
}

function openContext(repo: Repo): Context {
  const context = new Context(repo, loadTree(repo), loadLocations(repo));
  updateRows(context);
  return context;
}

function ignoreRawMode(): typeof process.stdin {
  return process.stdin;
}

function ignoreOutput(): boolean {
  return true;
}

/** Run a function which draws, without a terminal and without showing what it draws. */
function withoutScreen(run: () => void): void {
  const write = process.stdout.write;
  const setRawMode = process.stdin.setRawMode;
  process.stdout.write = ignoreOutput;
  process.stdin.setRawMode = ignoreRawMode;
  try {
    run();
  } finally {
    process.stdout.write = write;
    process.stdin.setRawMode = setRawMode;
  }
}

function succeed(): boolean {
  return true;
}

function fail(): void {
  throw new Error("something broke");
}

test("an unlocked file really moves to git, and stays there when it is edited", function unlockedMove() {
  const repo = create("echo x > a.pdf; git annex add -q a.pdf; git commit -qm a; git annex unlock -q a.pdf; git commit -qam unlock");
  expect(moveToGit(repo, [find(repo, "a.pdf")])).toBe(true);
  expect(shell(repo.workTree, "git cat-file -p HEAD:a.pdf")).toBe("x\n");
  shell(repo.workTree, "echo edited > a.pdf; git add a.pdf");
  expect(addedStorage(repo, "a.pdf")).toBe("git");
});

test("a new unlocked file can move from the annex to git", function unlockedNew() {
  const repo = create("echo x > n.txt; git -c annex.largefiles=anything add n.txt");
  expect(addedStorage(repo, "n.txt")).toBe("annex");
  expect(addSelection(repo, ["n.txt"], "git")).toBe("Stored in git: 1 file(s)");
  expect(addedStorage(repo, "n.txt")).toBe("git");
  // Removing the rule of the first choice makes git-annex look at the file once more.
  expect(addSelection(repo, ["n.txt"], "annex")).toBe("Stored in annex: 1 file(s)");
  shell(repo.workTree, "git annex unlock -q n.txt");
  expect(addSelection(repo, ["n.txt"], "git")).toBe("Stored in git: 1 file(s)");
  expect([addedStorage(repo, "n.txt"), readFileSync(join(repo.workTree, "n.txt"), "utf8")]).toEqual(["git", "x\n"]);
});

test("removing a folder keeps the content which an identical file still uses", function identical() {
  const repo = create("mkdir p q; echo same > p/a.pdf; echo same > q/b.pdf; echo other > p/c.pdf; git annex add -q .; git commit -qm i; " +
    "git clone -q . copy; (cd copy; git annex init -q copy; git annex get -q .); git remote add copy copy; git fetch -q copy; " +
    "git sparse-checkout set --cone p q");
  expect(uncheck(repo, [find(repo, "p")])).toBe(true);
  expect(readFileSync(join(repo.workTree, "q/b.pdf"), "utf8")).toBe("same\n");
  expect(shell(repo.workTree, "find .git/annex/objects -type f").trim().split("\n").length).toBe(1);
});

test("the question before a removal counts the files of the folders above", function question() {
  const repo = create("mkdir -p m/s; echo top > m/top.txt; echo s > m/s/s.txt; git add .; git commit -qm i; git sparse-checkout set --cone m/s");
  const text = removalQuestion(openContext(repo), [find(repo, "m/s")]);
  expect(text).toContain("(2 files");
  expect(text).toContain("includes 1 file(s)");
});

test("a folder which holds a staged deletion can be staged", function stagedDeletion() {
  const repo = create("mkdir n; echo 1 > n/a; echo 1 > n/b; git add n; git commit -qm n; git rm -q n/a; echo 2 > n/b");
  const context = { repo, unadded: new Map(), changes: loadChanges(repo) } as unknown as Context;
  expect(stagePaths(context, ["n/a", "n/b"])).toBe(null);
  expect(loadChanges(repo).staged.size).toBe(2);
});

/** Create a tank with a project which was pushed to a server of its own. */
function createProject(): Repo {
  return create("git init -q --bare -b main hub.git; mkdir -p code/sub/src code/sub/node_modules; echo f > code/f.txt; cd code/sub; " +
    "git init -q -b main; echo s > src/s.txt; echo pdf > doc.pdf; echo node_modules/ > .gitignore; echo x > node_modules/x; " +
    "git add .; git commit -qm s; git remote add origin ../../hub.git; git push -qu origin main; echo draft > draft.txt");
}

test("the files of a nested repository are added like any others, and it keeps working", function nested() {
  const repo = createProject();
  const project = join(repo.workTree, "code/sub");
  expect(marks(repo, ["code/sub/doc.pdf", "code/sub/src"]).get("code/sub/doc.pdf")).toContain("new → annex");
  expect(addSelection(repo, ["code"], null)).toBe("Added 5 file(s)");
  const files = "code/f.txt\ncode/sub/.gitignore\ncode/sub/doc.pdf\ncode/sub/draft.txt\ncode/sub/src/s.txt\n";
  expect(shell(repo.workTree, "git ls-files code")).toBe(files);
  expect([addedStorage(repo, "code/sub/doc.pdf"), addedStorage(repo, "code/sub/src/s.txt")]).toEqual(["annex", "git"]);
  // The project sees no change, and it can commit and push without the tank.
  expect(shell(project, "git status --porcelain")).toBe("?? draft.txt\n");
  shell(repo.workTree, "git commit -qm project");
  shell(project, "echo s2 > src/s.txt; echo new > src/new.txt; git add .; git commit -qm s2; git push -q");
  expect(shell(project, "git status --porcelain; git log --oneline @{upstream}..HEAD")).toBe("");
  expect([...loadChanges(repo).modified.keys()]).toEqual(["code/sub/src/s.txt"]);
  expect(addSelection(repo, ["code/sub"], null)).toBe("Added 1 file(s)");
  // Another copy of the tank gets the files, and no trace of the other repository.
  shell(repo.workTree, "git commit -qam later; git clone -q . ../copy-of-tank");
  expect(shell(join(base, "copy-of-tank"), "cat code/sub/src/new.txt; git ls-files -s | grep -c '^160000' || true")).toBe("new\n0\n");
});

test("one file of a nested repository can be added, un-added, and moved", function nestedMoves() {
  const repo = createProject();
  const file = "code/sub/src/s.txt";
  expect(toggleSelection(repo, [file])).toBe("Added 1 file(s)");
  expect(shell(repo.workTree, "git ls-files code")).toBe(`${file}\n`);
  expect(toggleSelection(repo, [file])).toBe("Un-added 1 file(s)");
  expect(addSelection(repo, [file], "annex")).toBe("Stored in annex: 1 file(s)");
  expect(addSelection(repo, [file], "git")).toBe("Stored in git: 1 file(s)");
  shell(repo.workTree, "git commit -qm one");
  expect(moveToAnnex(repo, [find(repo, file)])).toBe(true);
  expect(addedStorage(repo, file)).toBe("annex");
  expect(moveToGit(repo, [find(repo, file)])).toBe(true);
  expect(shell(repo.workTree, `git cat-file -p HEAD:${file}; git ls-files code`)).toBe(`s\n${file}\n`);
  expect(shell(join(repo.workTree, "code/sub"), "git status --porcelain")).toBe("?? draft.txt\n");
});

test("folder names with special characters can be checked out and removed", function specialNames() {
  const names = ["br[1]", 'say "hi"', "back\\slash", "étude"];
  const repo = create("mkdir keep; echo k > keep/k; for n in 'br[1]' 'say \"hi\"' 'back\\slash' 'étude'; do mkdir \"$n\"; echo z > \"$n/z\"; done; " +
    "git add .; git commit -qm i; git sparse-checkout set --cone keep");
  const nodes: TreeNode[] = [];
  for (const name of names) nodes.push(find(repo, name));
  expect(checkOut(repo, nodes)).toBe(true);
  expect(uncheck(repo, [find(repo, "keep")])).toBe(true);
  expect(sparseFolders(repo).sort()).toEqual([...names].sort());
  expect(uncheck(repo, [find(repo, "br[1]")])).toBe(true);
  expect([existsSync(join(repo.workTree, "br[1]/z")), existsSync(join(repo.workTree, 'say "hi"/z'))]).toEqual([false, true]);
});

test("a repository without a sparse checkout can be read", function notSparse() {
  const origin = create("");
  shell(base, `git clone -q "${origin.workTree}" plain-clone`);
  shell(origin.workTree, "echo n > new.txt; git add new.txt; git commit -qm new");
  shell(join(base, "plain-clone"), "git fetch -q");
  const repo = new Repo(join(base, "plain-clone/.git"), join(base, "plain-clone"));
  expect([isSparse(repo), incomingChanges(repo).get("new.txt")!.included]).toEqual([false, true]);
});

test("a file which was deleted on both sides has no row", function deletedTwice() {
  const origin = create("mkdir p; echo c > p/c; echo d > p/d; git add .; git commit -qm i");
  shell(base, `git clone -q "${origin.workTree}" twice`);
  shell(origin.workTree, "git rm -q p/c; git commit -qm deleted");
  shell(join(base, "twice"), "git fetch -q; git rm -q p/c; git commit -qm 'deleted here'");
  const repo = new Repo(join(base, "twice/.git"), join(base, "twice"));
  const root = loadTree(repo);
  applyIncoming(root, incomingChanges(repo));
  expect([findNode(root, "p/c"), root.incomingCount]).toEqual([null, 0]);
});

test("the planned storage agrees with git-annex", function planned() {
  const repo = create("echo pdf > a.pdf; echo 0123456789 > big.bin; echo h > .hidden", "* annex.largefiles=largerthan=3b\n");
  expect([plannedStorage(repo, "big.bin"), plannedStorage(repo, ".hidden")]).toEqual(["annex", "git"]);
  writeFileSync(join(repo.workTree, ".gitattributes"), "* annex.largefiles=mimetype=text/plain\n");
  expect(plannedStorage(repo, "big.bin")).toBe(null);
  writeFileSync(join(repo.workTree, ".gitattributes"), "* annex.largefiles=include=*.pdf\n");
  // The git directory of the tank is not at the default place, so git-annex cannot find it alone.
  renameSync(join(repo.workTree, ".git"), join(repo.workTree, ".anx"));
  const moved = new Repo(join(repo.workTree, ".anx"), repo.workTree);
  expect([plannedStorage(moved, "a.pdf"), plannedStorage(moved, "big.bin")]).toEqual(["annex", "git"]);
});

test("only the exact forms of a link and of a pointer lead to the annex", function keys() {
  expect(annexKey("see .git/annex/objects/ for the content\n")).toBe(null);
  expect(annexKey("/annex/objects/SHA256E-s12--abc.pdf\n")).toBe("SHA256E-s12--abc.pdf");
  expect(annexKey("../.git/annex/objects/aa/bb/SHA256E-s12--abc.pdf/SHA256E-s12--abc.pdf")).toBe("SHA256E-s12--abc.pdf");
  expect([annexSize("/annex/objects/SHA256E-s12--abc.pdf"), annexSize("/annex/objects/URL--http&c%%host%a-s5-b")]).toEqual([12, 0]);
});

test("the copies of a key with special characters are found", function urlKey() {
  const key = "URL--http://example.com/a?b&c%d";
  const repo = create(`git annex fromkey --force '${key}' u.pdf; git commit -qm u; git annex setpresentkey '${key}' "$(git config annex.uuid)" 1; git annex merge -q`);
  expect(loadLocations(repo).places.get(find(repo, "u.pdf").key!)!.length).toBe(1);
});

test("a new file which was deleted from the disk can be un-added", function deletedNew() {
  const repo = create("echo x > n.txt; git add n.txt; rm n.txt");
  expect(unaddFiles(repo, ["n.txt"])).toBe(null);
  expect(shell(repo.workTree, "git status --porcelain")).toBe("");
});

test("a quiet command is logged, and its failure is never empty", function quietFailure() {
  const repo = create("printf '#!/bin/sh\\nexit 1\\n' > .git/hooks/pre-commit; chmod +x .git/hooks/pre-commit; echo y > y; git add y");
  expect(runQuietly(repo, ["commit", "-qm", "refused by the hook"])).toContain("failed");
  expect(readLog().join("\n")).toContain("refused by the hook");
});

test("a nested repository which changed can be shown", function gitlink() {
  const repo = create("git init -q sub; (cd sub; git commit -q --allow-empty -m s); git add sub 2>/dev/null; git commit -qm sub; cd sub; git commit -q --allow-empty -m t");
  const lines: string[] = [];
  for (const row of changeRows(loadChanges(repo))) if (row.kind === "file") lines.push(...rowDiff(repo, row));
  expect(lines.join("\n")).toContain("another git repository");
});

test("stopping the check of the server also stops git", async function stops() {
  const origin = create("");
  shell(base, `git clone -q "${origin.workTree}" slow`);
  const folder = join(base, "slow");
  writeFileSync(join(folder, "slow.sh"), "#!/bin/sh\necho $$ > \"" + join(base, "pid") + "\"\nexec sleep 30\n");
  shell(folder, `git annex init -q slow; chmod +x slow.sh; git config remote.origin.uploadpack '${join(folder, "slow.sh")}'`);
  const context = openContext(new Repo(join(folder, ".git"), folder));
  const child = startRefresh(context.repo);
  context.fetching = child;
  for (let attempt = 0; attempt < 100 && !existsSync(join(base, "pid")); attempt++) await Bun.sleep(50);
  stopRefresh(context);
  expect(isGroupRunning(child.pid)).toBe(false);
  expect(Bun.spawnSync(["kill", "-0", readFileSync(join(base, "pid"), "utf8").trim()], { stderr: "ignore" }).exitCode).not.toBe(0);
});

test("the custom SSH command is kept", function sshCommand() {
  delete process.env.GIT_SSH_COMMAND;
  const repo = create("git config core.sshCommand 'ssh -i key'");
  expect(quietSshCommand(repo)).toStartWith("ssh -i key -o BatchMode=yes");
});

test("the result of an action and the state of the server are up to date afterwards", function afterAction() {
  const context = openContext(create(""));
  context.serverKnown = true;
  context.server = "3 checked out files are behind the server.";
  withoutScreen(perform.bind(null, context, succeed, []));
  withoutScreen(returnToScreen.bind(null, context));
  expect([context.message, context.server]).toEqual(["Done.", "Everything checked out is up to date."]);
});

test("an error is shown, and the viewer goes on", function survives() {
  const context = openContext(create(""));
  Object.assign(context, { mode: "confirm", pendingAction: fail });
  withoutScreen(onKey.bind(null, context, Buffer.from("y")));
  expect([context.message, context.mode]).toEqual(["Error: something broke", "browse"]);
  // A repository which cannot be read is reported in the same way.
  rmSync(join(context.repo.gitDir, "HEAD"));
  withoutScreen(onKey.bind(null, context, Buffer.from("r")));
  expect(context.message).toStartWith("Error: git ");
  expect(runInteractive(context.repo, ["no-such-program"])).toContain("not installed");
});

test("wide characters take two columns, and long log lines are folded", function columns() {
  for (const text of ["日本の楽譜", "e\u0301tude", "👩‍👩‍👧 family", "plain"]) {
    for (const width of [4, 7, 20]) expect(Bun.stringWidth(fit(text, width))).toBe(width);
  }
  const folded = foldLog(["$ " + "x".repeat(25), "", "end"], 10);
  const texts: string[] = [];
  for (const line of folded) texts.push(line.text);
  expect(texts).toEqual(["$ xxxxxxxx", "xxxxxxxxxx", "xxxxxxx", "", "end"]);
});
