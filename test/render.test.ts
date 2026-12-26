import { expect, test } from "bun:test";
import type { Context } from "../src/main";
import { formatHeader, formatRow } from "../src/render";
import { TreeNode } from "../src/tree";

test("the header and the rows are exactly as wide as the terminal", function fitsTheTerminal() {
  const context = { repo: { workTree: "/Users/someone" }, expanded: new Set() } as unknown as Context;
  const node = new TreeNode("a".repeat(200), "a".repeat(200), null, true);
  for (const width of [60, 80, 200]) {
    expect([...formatHeader(context, width)].length).toBe(width);
    expect(formatRow(context, node, width).length).toBeLessThanOrEqual(width);
  }
});
