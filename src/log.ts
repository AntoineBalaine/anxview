import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** The file which keeps the commands that the viewer ran, with their output. */
export function logPath(): string {
  return process.env.ANXVIEW_LOG ?? join(homedir(), ".cache", "anxview", "log");
}

export function writeLog(text: string): void {
  mkdirSync(dirname(logPath()), { recursive: true });
  appendFileSync(logPath(), text);
}

/**
 * Turn the raw output of commands into readable lines. Progress bars rewrite their line with a
 * carriage return, so we only keep the last state of each line, and we remove colour codes.
 */
export function cleanLines(text: string): string[] {
  const lines: string[] = [];
  for (const line of text.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "").split("\n")) {
    const states = line.replace(/\r+$/, "").split("\r");
    lines.push(states[states.length - 1]!.replace(/\t/g, "  "));
  }
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** Return the most recent lines of the log. */
export function readLog(limit = 5000): string[] {
  if (!existsSync(logPath())) return [];
  return cleanLines(readFileSync(logPath(), "utf8")).slice(-limit);
}
