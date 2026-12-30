import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const src = readFileSync(join(__dirname, "AddWaySheet.tsx"), "utf8");
/** The first page of the sheet: one `Row` for each place a route can come from. */
const rows = src
  .slice(
    src.indexOf('{mode === "sources" ?'),
    src.indexOf('{mode === "routes" ?'),
  )
  .split("<Row")
  .slice(1);

describe("Add a way at a place with all the routes it can hold", () => {
  // Mutation: give any source row `disabled={busy}`, or drop the reason from
  // its subtitle, and a full place offers a list whose every pick is refused.
  it("disables every source and says why", () => {
    expect(rows).toHaveLength(5);
    for (const row of rows) {
      // The pen folds "full" into its own blocked reason.
      expect(row).toMatch(
        /disabled=\{busy \|\| (routesFull|drawBlocked !== undefined)\}/,
      );
      expect(row).toMatch(
        /subtitle=\{\s*(routesFull\s*\?\s*ADD_WAY\.copy\.routesFull|drawBlocked \?\?)/,
      );
    }
  });
});
