/** The programs which can write to the clipboard, on macOS and on Linux. */
export const clipboardCommands = [["pbcopy"], ["wl-copy"], ["xclip", "-selection", "clipboard"]];

/** Return true when one of the clipboard programs accepted the text. */
export function copyToClipboard(text: string): boolean {
  for (const command of clipboardCommands) {
    if (Bun.which(command[0]!) === null) continue;
    return Bun.spawnSync(command, { stdin: Buffer.from(text) }).exitCode === 0;
  }
  return false;
}
