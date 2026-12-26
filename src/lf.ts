import { join } from "node:path";
import { actionEnvironment, type Repo } from "./git";

/**
 * The commands which lf receives when the viewer opens it. The configuration of the user still
 * applies, and nothing is written to it. Paths are passed in variables so they need no quoting.
 */
export function lfCommands(): string[] {
  const tool = '"$ANXVIEW_BUN" "$ANXVIEW_TOOL"';
  return [
    "set info custom",
    `cmd on-load &${tool} marks "$@"`,
    // A piped command ("%") leaves lf on the screen, so that it does not flicker.
    `cmd open %${tool} toggle`,
    `cmd anxview-toggle %${tool} toggle`,
    `cmd anxview-annex %${tool} add-annex`,
    `cmd anxview-git %${tool} add-git`,
    // "!" runs a command and waits for a key, so that the list can be read.
    `cmd anxview-help !${tool} help`,
    "map ? anxview-help",
    "map <f-1> anxview-help",
    "map <space> anxview-toggle",
    "map <enter> open",
    "map X anxview-annex",
    "map T anxview-git",
    'set promptfmt "\\033[1mAdd files\\033[0m  %d  —  space add/un-add, X annex, T git, ? keys, q back"',
  ];
}

/** Open lf in a folder, and wait for the user to quit it. */
export function openLf(repo: Repo, folder: string): boolean {
  if (Bun.which("lf") === null) return false;
  const args = ["lf"];
  for (const command of lfCommands()) args.push("-command", command);
  args.push(folder);
  const result = Bun.spawnSync(args, {
    cwd: folder,
    env: { ...actionEnvironment(repo), ANXVIEW_BUN: process.execPath, ANXVIEW_TOOL: join(import.meta.dir, "lfTool.ts") },
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });
  return result.success;
}
