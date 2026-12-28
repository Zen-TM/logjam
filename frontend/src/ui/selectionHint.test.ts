import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Draws a plan's tiles; the hint is its page's. */
const HINT_ELSEWHERE: Record<string, string> = {
  "components/plans/PlanBulkBar.tsx": "components/plans/PlanDetailPanel.tsx",
};

const read = (file: string) => readFileSync(join(SRC, file), "utf8");

describe("a list with tiles to tick", () => {
  // Mutation: delete `<SelectionHint />` from any panel that draws a
  // `TileCheckbox`.
  it("says the selection keys", () => {
    const lists = readdirSync(SRC, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".tsx") && !file.endsWith(".test.tsx"))
      .filter((file) => read(file).includes("<TileCheckbox"));
    expect(lists.length).toBeGreaterThanOrEqual(9);
    expect(
      lists.filter(
        (file) =>
          !read(HINT_ELSEWHERE[file] ?? file).includes("<SelectionHint"),
      ),
    ).toEqual([]);
  });
});
