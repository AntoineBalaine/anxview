import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { output, readGit, type Repo } from "./git";
import type { TreeNode } from "./tree";

/** What git-annex has recorded about the machines which hold each piece of content. */
export class LocationLog {
  /** The identifiers of the repositories which hold the content, indexed by annex key. */
  places = new Map<string, string[]>();
  /** The identifier of this machine's repository, or an empty text when it has none. */
  self = "";
  /** The repositories which were declared dead. Git-annex no longer counts what they hold as copies. */
  dead = new Set<string>();
  /** For each repository identifier, the time of its most recent line in the location logs. */
  seen = new Map<string, number>();
  /** A readable name for each repository identifier. */
  names = new Map<string, string>();
  /** How long ago the log was last written, as git describes it. */
  age = "never";
}

/** The number of files and their total size. */
export class Tally {
  files = 0;
  bytes = 0;

  add(bytes: number): void {
    this.files += 1;
    this.bytes += bytes;
  }
}

/** The summary of the copies of all the files at or below a node. */
export class Summary {
  annexed = new Tally();
  plain = new Tally();
  machines = new Map<string, Tally>();
  noCopy = new Tally();
  oneCopy = new Tally();
  /** The files which only have one copy, grouped by the machine which holds it. */
  oneCopyOn = new Map<string, Tally>();
}

/** Git-annex escapes a few characters of a key in order to use it as a file name. */
export function decodeKey(name: string): string {
  return name.replaceAll("%", "/").replaceAll("&c", ":").replaceAll("&s", "%").replaceAll("&a", "&");
}

export function keyFromLogPath(path: string): string {
  return decodeKey(path.slice(path.lastIndexOf("/") + 1, -".log".length));
}

/**
 * Each line of a location log is "TIMESTAMP STATUS UUID", where the status "1" means that the
 * repository has the content. For each repository, only the most recent line counts.
 */
export function parseLocationLog(text: string, seen?: Map<string, number>): string[] {
  const latest = new Map<string, [number, string]>();
  for (const line of text.split("\n")) {
    const [timestamp, status, uuid] = line.split(" ");
    if (!uuid) continue;
    const time = parseFloat(timestamp!);
    if (seen && time > (seen.get(uuid) ?? 0)) seen.set(uuid, time);
    const previous = latest.get(uuid);
    if (!previous || time >= previous[0]) latest.set(uuid, [time, status!]);
  }
  const places: string[] = [];
  for (const [uuid, entry] of latest) {
    if (entry[1] === "1") places.push(uuid);
  }
  return places.sort();
}

/**
 * Each line of the trust log is "UUID STATUS timestamp=TIME", where the status "X" means that the
 * repository is dead. For each repository, only the most recent line counts.
 */
export function parseDead(text: string): Set<string> {
  const latest = new Map<string, number>();
  const dead = new Set<string>();
  for (const line of text.split("\n")) {
    const [uuid, status, stamp] = line.split(" ");
    if (!uuid || !status) continue;
    const time = parseFloat((stamp ?? "").replace("timestamp=", "")) || 0;
    if (time < (latest.get(uuid) ?? 0)) continue;
    latest.set(uuid, time);
    if (status === "X") dead.add(uuid);
    else dead.delete(uuid);
  }
  return dead;
}

/** Read many blobs in one process. The blobs which are not stored locally are left out. */
export function readBlobs(repo: Repo, shas: Set<string>): Map<string, string> {
  const blobs = new Map<string, string>();
  if (shas.size === 0) return blobs;
  const input = Buffer.from([...shas].join("\n") + "\n");
  const output = readGit(repo, ["cat-file", "--batch"], input);
  let offset = 0;
  while (offset < output.length) {
    const endOfHeader = output.indexOf(10, offset);
    const header = output.toString("utf8", offset, endOfHeader).split(" ");
    offset = endOfHeader + 1;
    if (header[1] === "missing") continue;
    const size = Number(header[2]);
    blobs.set(header[0]!, output.toString("utf8", offset, offset + size));
    offset += size + 1;
  }
  return blobs;
}

/** Name each repository after its description, and mark this machine and the git remotes. */
export function readNames(repo: Repo, uuidLog: string): Map<string, string> {
  const names = new Map<string, string>();
  for (const line of uuidLog.split("\n")) {
    const space = line.indexOf(" ");
    if (space < 0) continue;
    const description = line.slice(space + 1).replace(/ timestamp=\S+$/, "");
    names.set(line.slice(0, space), description);
  }
  const output = readGit(repo, ["config", "--get-regexp", "annex[-.]uuid$"]).toString("utf8");
  for (const line of output.split("\n")) {
    const [setting, uuid] = line.split(" ");
    if (!uuid) continue;
    const label = setting === "annex.uuid" ? "this machine" : setting!.split(".")[1]!;
    names.set(uuid, `${names.get(uuid) ?? uuid} (${label})`);
  }
  return names;
}

export function decodeSeparator(match: string): string {
  return match === "__" ? "_" : "/";
}

/**
 * Git-annex writes a new record to its journal first, and commits it to its branch later, for
 * example after a `git add`. We therefore read the journal on top of the branch.
 */
export function applyJournal(repo: Repo, log: LocationLog): void {
  const journal = join(repo.gitDir, "annex", "journal");
  if (!existsSync(journal)) return;
  for (const name of readdirSync(journal)) {
    const path = name.replace(/__|_/g, decodeSeparator);
    const isLocationLog = path.split("/").length === 3 && path.endsWith(".log");
    if (!isLocationLog && path !== "trust.log") continue;
    try {
      if (path === "trust.log") {
        log.dead = parseDead(readFileSync(join(journal, name), "utf8"));
        continue;
      }
      log.places.set(keyFromLogPath(path), parseLocationLog(readFileSync(join(journal, name), "utf8"), log.seen));
    } catch {
      // The entry was committed to the branch while we were reading the folder.
    }
  }
}

/** Read the location logs from the git-annex branch, without contacting the server. */
export function loadLocations(repo: Repo): LocationLog {
  const log = new LocationLog();
  const listing = readGit(repo, ["ls-tree", "-r", "-z", "git-annex"]).toString("utf8");
  const paths = new Map<string, string>();
  const shas = new Set<string>();
  for (const record of listing.split("\0")) {
    const tab = record.indexOf("\t");
    if (tab < 0) continue;
    const path = record.slice(tab + 1);
    // The location logs are two folders deep, unlike the other logs of the branch.
    const isLocationLog = path.split("/").length === 3 && path.endsWith(".log");
    if (!isLocationLog && path !== "uuid.log" && path !== "trust.log") continue;
    const sha = record.slice(0, tab).split(" ")[2]!;
    paths.set(path, sha);
    shas.add(sha);
  }
  const blobs = readBlobs(repo, shas);
  for (const [path, sha] of paths) {
    if (path === "uuid.log" || path === "trust.log") continue;
    log.places.set(keyFromLogPath(path), parseLocationLog(blobs.get(sha) ?? "", log.seen));
  }
  log.dead = parseDead(blobs.get(paths.get("trust.log") ?? "") ?? "");
  applyJournal(repo, log);
  log.self = output(repo, ["config", "annex.uuid"]).trim();
  log.names = readNames(repo, blobs.get(paths.get("uuid.log") ?? "") ?? "");
  log.age = readGit(repo, ["log", "-1", "--format=%cr", "git-annex"]).toString("utf8").trim();
  return log;
}

export function tallyFor(tallies: Map<string, Tally>, uuid: string): Tally {
  let tally = tallies.get(uuid);
  if (!tally) {
    tally = new Tally();
    tallies.set(uuid, tally);
  }
  return tally;
}

/** Return the repositories whose copy of a key counts, which leaves out the dead ones. */
export function livePlaces(log: LocationLog, key: string): string[] {
  const places: string[] = [];
  for (const uuid of log.places.get(key) ?? []) {
    if (!log.dead.has(uuid)) places.push(uuid);
  }
  return places;
}

/** Add one file to a summary. */
export function summarizeFile(summary: Summary, log: LocationLog, node: TreeNode): void {
  if (node.onlyOnServer) return;
  if (node.key === null) {
    summary.plain.add(node.bytes);
    return;
  }
  summary.annexed.add(node.bytes);
  const places = livePlaces(log, node.key);
  if (places.length === 0) summary.noCopy.add(node.bytes);
  if (places.length === 1) {
    summary.oneCopy.add(node.bytes);
    tallyFor(summary.oneCopyOn, places[0]!).add(node.bytes);
  }
  for (const uuid of places) tallyFor(summary.machines, uuid).add(node.bytes);
}

export function summarize(summary: Summary, log: LocationLog, node: TreeNode): void {
  if (!node.children) {
    summarizeFile(summary, log, node);
    return;
  }
  for (const child of node.children.values()) summarize(summary, log, child);
}
