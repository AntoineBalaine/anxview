import { beforeAll, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Repo } from "../src/git";
import { collectHealth, readUnused } from "../src/health";
import { healthKey, healthRows, openHealth, resumeScan, startScan, stopScan, watchScan } from "../src/healthView";
import { loadLocations } from "../src/locations";
import { Context, isGroupRunning, stopBackground, updateRows, watchRefresh } from "../src/main";
import { keySize, loadTree } from "../src/tree";

const base = realpathSync(mkdtempSync(join(tmpdir(), "anxview-health-")));
const repo = new Repo(join(base, ".git"), base);
// The commands of the tests must not be written into the real log of the user.
process.env.ANXVIEW_LOG = join(base, "log");

function shell(script: string): void {
  const result = Bun.spawnSync(["sh", "-ec", script], { cwd: base, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
}

function openContext(): Context {
  const locations = loadLocations(repo);
  const context = new Context(repo, loadTree(repo, locations), locations);
  updateRows(context);
  return context;
}

/** Return the text of the first row which contains a label. */
function rowText(context: Context, label: string): string {
  for (const row of healthRows(context)) if (row.text.includes(label)) return row.text;
  return "";
}

beforeAll(function prepare(): void {
  writeFileSync(join(base, ".gitattributes"), "* annex.largefiles=include=*.pdf\n");
  shell("git init -q -b main . && git annex init -q x && mkdir docs && echo one > docs/a.pdf && " +
    "echo gone > docs/old.pdf && echo plain > c.txt && git annex add -q docs && git add . && git commit -qm initial");
  shell("git rm -q docs/old.pdf && git commit -qm removal");
  // This link leads into a git directory which does not exist here.
  symlinkSync("../.elsewhere/annex/objects/aa/bb/SHA256E-s4--x.pdf/SHA256E-s4--x.pdf", join(base, "docs/broken.pdf"));
  shell("git add docs/broken.pdf && echo changed >> c.txt");
});

test("the figures describe the copies, the changes and the broken links", function figures() {
  const context = openContext();
  const health = collectHealth(repo, context.locations, context.root);
  expect([health.summary.oneCopy.files, health.summary.noCopy.files, health.summary.plain.files]).toEqual([1, 1, 2]);
  expect([health.atRisk.length, health.atRisk[0]!.path]).toEqual([1, "docs"]);
  expect(health.brokenLinks).toEqual(["docs/broken.pdf"]);
  expect([health.uncommitted, health.unpushed]).toEqual([2, 0]);
});

test("the scan runs in the background and saves what is unused", async function scan() {
  const context = openContext();
  openHealth(context);
  expect(readUnused(repo)).toBeNull();
  startScan(context);
  expect(rowText(context, "unused content")).toContain("scanning");
  await context.scan!.exited;
  await Bun.sleep(100);
  expect(context.scan).toBeNull();
  expect([readUnused(repo)!.tally.files, readUnused(repo)!.tally.bytes]).toEqual([1, 5]);
});

test("a scan can be stopped", function stops() {
  const context = openContext();
  startScan(context);
  const group = context.scan!.pid;
  expect(isGroupRunning(group)).toBe(true);
  stopScan(context);
  expect([context.scan, isGroupRunning(group)]).toEqual([null, false]);
});

test("Enter on a folder shows it in the tank", function enter() {
  const context = openContext();
  openHealth(context);
  const rows = healthRows(context);
  while (rows[context.healthCursor]!.path !== "docs") context.healthCursor += 1;
  healthKey(context, "\r");
  expect([context.showHealth, context.rows[context.cursor]!.path]).toEqual([false, "docs"]);
});

test("the scan starts on its own once the server has been checked", async function starts() {
  const context = openContext();
  // There is no server here, so the check fails, and the scan must start all the same.
  context.mode = "pause";
  await watchRefresh(context);
  expect(context.scan).not.toBeNull();
  await context.scan!.exited;
  await Bun.sleep(100);
  expect([context.scan, context.scanned]).toEqual([null, true]);
});

test("a scan which u has started begins again after an action", async function resumes() {
  const context = openContext();
  context.scanned = true;
  startScan(context);
  stopBackground(context);
  resumeScan(context);
  expect(context.scan).not.toBeNull();
  await context.scan!.exited;
});

test("a scan which fails without an error text is not taken for a success", async function silentFailure() {
  const context = openContext();
  openHealth(context);
  context.mode = "pause";
  context.scan = Bun.spawn(["sh", "-c", "exit 3"], { stdin: "ignore", stdout: "ignore", stderr: "pipe" });
  await watchScan(context, context.scan);
  expect(rowText(context, "unused content")).toContain("the scan failed: it ended with the status 3");
});

test("a dead repository, missing content and identical files are counted as git-annex does", function counts() {
  shell("git commit -qm more && mkdir same && echo twin > same/1.pdf && echo twin > same/2.pdf && git annex add -q same && git commit -qm same && " +
    "git clone -q . copy && (cd copy && git annex init -q copy && git annex get -q docs/a.pdf same) && git remote add copy copy && " +
    "git annex sync -q --no-content copy");
  const before = openContext();
  openHealth(before);
  expect([before.health!.summary.oneCopy.files, before.health!.stored.files, before.health!.stored.bytes]).toEqual([0, 2, 9]);
  shell("git annex drop -q docs/a.pdf");
  const dropped = openContext();
  openHealth(dropped);
  // The commit has repaired the broken link, but its content is not here either.
  expect([dropped.health!.missing.files, dropped.health!.brokenLinks.length]).toEqual([2, 0]);
  shell("git annex dead copy 2>/dev/null");
  const after = openContext();
  openHealth(after);
  expect([after.health!.summary.oneCopy.files, after.health!.summary.noCopy.files]).toEqual([2, 2]);
  expect(rowText(after, "copy (copy)")).toContain("dead, not counted");
});

test("the size of a key is only read before its name", function sizes() {
  expect([keySize("SHA256E-s12--abc.pdf"), keySize("URL--http://host/a-s5-b")]).toEqual([12, 0]);
});
