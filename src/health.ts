import { existsSync, readFileSync, statfsSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { loadChanges } from "./changes";
import { readGit, type Repo } from "./git";
import { Summary, summarize, Tally, type LocationLog } from "./locations";
import { addMissing, keySize, parseIndex, readLinkTargets, type TreeNode } from "./tree";

/** The figures of the health view, which are computed when it opens. */
export class Health {
  summary = new Summary();
  /** The top folders which hold files with a single copy, with the largest first. */
  atRisk: { path: string; tally: Tally }[] = [];
  uncommitted = 0;
  unpushed = 0;
  /** The links which lead to annexed content, but which do not open on this machine. */
  brokenLinks: string[] = [];
  /** The files which are checked out, but whose content is not on this machine. */
  missing = new Tally();
  /** The content on this machine, where identical files count once because git-annex stores one copy. */
  stored = new Tally();
  freeBytes = 0;
}

/** The content which no file uses anymore, as found by the last scan of git-annex. */
export class Unused {
  tally = new Tally();
  scanned = new Date(0);
}

export function compareRisk(first: Health["atRisk"][number], second: Health["atRisk"][number]): number {
  return second.tally.bytes - first.tally.bytes;
}

export function addTally(total: Tally, part: Tally): void {
  total.files += part.files;
  total.bytes += part.bytes;
}

export function addSummary(total: Summary, part: Summary): void {
  addTally(total.annexed, part.annexed);
  addTally(total.plain, part.plain);
  addTally(total.noCopy, part.noCopy);
  addTally(total.oneCopy, part.oneCopy);
  for (const [uuid, tally] of part.machines) {
    if (!total.machines.has(uuid)) total.machines.set(uuid, new Tally());
    addTally(total.machines.get(uuid)!, tally);
  }
}

/** Summarise each top entry separately, so that we learn where the files with a single copy are. */
export function collectCopies(health: Health, log: LocationLog, root: TreeNode): void {
  for (const child of root.children!.values()) {
    const summary = new Summary();
    summarize(summary, log, child);
    addSummary(health.summary, summary);
    if (summary.oneCopy.files > 0) health.atRisk.push({ path: child.path, tally: summary.oneCopy });
  }
  health.atRisk.sort(compareRisk);
}

/** Add up the content which this machine holds. The keys which were counted already are in `counted`. */
export function collectStored(stored: Tally, log: LocationLog, node: TreeNode, counted: Set<string>): void {
  if (node.children) {
    for (const child of node.children.values()) collectStored(stored, log, child, counted);
    return;
  }
  if (node.key === null || counted.has(node.key) || !log.places.get(node.key)?.includes(log.self)) return;
  counted.add(node.key);
  stored.add(keySize(node.key));
}

/**
 * Find the checked out links which lead into a folder which this machine does not have. This happens
 * when a link was made on a machine which names its git directory differently. We look at each folder
 * of content only once, so that we do not have to follow every link.
 */
export function findBrokenLinks(repo: Repo): string[] {
  const files = parseIndex(readGit(repo, ["ls-files", "--stage", "-t", "-z"]).toString("utf8"));
  const targets = readLinkTargets(repo, files);
  const known = new Map<string, boolean>();
  const broken: string[] = [];
  for (const file of files) {
    if (file.mode !== "120000" || !file.checkedOut) continue;
    const target = targets.get(file.sha) ?? "";
    const end = target.indexOf("/annex/objects/");
    if (end < 0) continue;
    const folder = resolve(repo.workTree, dirname(file.path), target.slice(0, end), "annex", "objects");
    if (!known.has(folder)) known.set(folder, existsSync(folder));
    if (!known.get(folder)) broken.push(file.path);
  }
  return broken;
}

export function collectHealth(repo: Repo, log: LocationLog, root: TreeNode): Health {
  const health = new Health();
  collectCopies(health, log, root);
  collectStored(health.stored, log, root, new Set());
  addMissing(root, health.missing);
  const changes = loadChanges(repo);
  health.uncommitted = new Set([...changes.staged.keys(), ...changes.modified.keys(), ...changes.conflicts.keys()]).size;
  health.unpushed = changes.commits.length;
  health.brokenLinks = findBrokenLinks(repo);
  const disk = statfsSync(repo.workTree);
  health.freeBytes = disk.bavail * disk.bsize;
  return health;
}

/** Git-annex saves the result of a scan, as lines of a number and a key. Return null before any scan. */
export function readUnused(repo: Repo): Unused | null {
  const path = join(repo.gitDir, "annex", "unused");
  if (!existsSync(path)) return null;
  const unused = new Unused();
  unused.scanned = statSync(path).mtime;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const key = line.slice(line.indexOf(" ") + 1);
    if (key === "") continue;
    unused.tally.add(keySize(key));
  }
  return unused;
}
