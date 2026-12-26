import { expect, test } from "bun:test";
import type { Context } from "../src/main";
import { formatDetails } from "../src/details";
import { LocationLog, Summary } from "../src/locations";
import { formatHelp, helpWidth } from "../src/help";
import { formatQuestion, questionWidth } from "../src/modal";
import { formatHeader, formatRow } from "../src/render";
import { TreeNode } from "../src/tree";

test("the header and the rows are exactly as wide as the terminal", function fitsTheTerminal() {
  const context = { repo: { workTree: "/Users/someone" }, expanded: new Set(), selection: new Set() } as unknown as Context;
  const node = new TreeNode("a".repeat(200), "a".repeat(200), null, true);
  for (const width of [60, 80, 200]) {
    expect([...formatHeader(context, width)].length).toBe(width);
    for (const selected of [true, false]) {
      const visible = formatRow(context, node, width, selected).replace(/\x1b\[[0-9;]*m/g, "");
      expect([...visible].length).toBeLessThanOrEqual(width);
    }
  }
});

test("the details panel has the requested width and height", function panelFits() {
  const log = new LocationLog();
  log.names.set("some-uuid", "a machine with a very long name ".repeat(4));
  const summary = new Summary();
  summary.annexed.add(10);
  summary.machines.set("some-uuid", summary.annexed);
  summary.oneCopyOn.set("some-uuid", summary.annexed);
  const node = new TreeNode("b".repeat(90), "b".repeat(90), null, true);
  for (const height of [4, 30]) {
    const lines = formatDetails(log, node, summary, 30, height);
    expect(lines.length).toBe(height);
    for (const line of lines) expect([...line.replace(/\x1b\[[0-9;]*m/g, "")].length).toBe(30);
  }
});

test("all the lines of the help window have the same width", function helpFits() {
  for (const width of [30, 80, 200]) {
    for (const line of formatHelp(width)) {
      expect([...line.replace(/\x1b\[[0-9;]*m/g, "")].length).toBe(helpWidth(width));
    }
  }
});

test("a long question is wrapped inside its window", function questionFits() {
  for (const width of [40, 80, 200]) {
    const lines = formatQuestion(`Check out "${"a long name/".repeat(20)}"?`, width);
    for (const line of lines) {
      expect([...line.replace(/\x1b\[[0-9;]*m/g, "")].length).toBe(questionWidth(width));
    }
  }
});
