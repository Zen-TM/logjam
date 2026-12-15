import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// A latitude or longitude field routes what it is given through
// `coordinateEntry` (shared/src/coordinates.ts), so a pasted point (a
// "lat, lng" pair, a grid reference) fills both fields instead of one field
// keeping, or joining, the lot.
//
// Mutation that turns it red: in any of these forms, drop `coordinateEntry`
// (or the NumberField `coordinate` prop) from the Longitude field alone, or
// add a Latitude or Longitude field that does not use it.
const SRC = dirname(fileURLToPath(import.meta.url));
const FIELD =
  /label="(Latitude|Longitude)"|label=\{copy\.item(Latitude|Longitude)\}|label=\{PLACE_FORM\.copy\.(latitude|longitude)\}/;
// With the whitespace gone, so a call a formatter wrapped still reads.
const routed = (text: string, axis: string) =>
  new RegExp(
    `coordinateEntry\\([^)]*"${axis}"|axis:"${axis}"|enterCoordinate\\("${axis}"`,
  ).test(text.replace(/\s+/g, ""));

describe("coordinate fields", () => {
  it("all take a pasted point", () => {
    const fields = readdirSync(SRC, { recursive: true })
      .map(String)
      .filter((f) => f.endsWith(".tsx") && !f.includes(".test."))
      .map((f) => ({ f, text: readFileSync(join(SRC, f), "utf8") }))
      .filter(({ text }) => FIELD.test(text));
    // Not vacuous: the scan finds the fields it guards.
    expect(fields.length).toBeGreaterThan(1);
    const bare = fields.flatMap(({ f, text }) =>
      ["latitude", "longitude"]
        .filter((axis) => !routed(text, axis))
        .map((axis) => `${f}: ${axis}`),
    );
    expect(bare).toEqual([]);
  });

  // A grid reference is typed, so it is read when the field is left, and a
  // short one is read against the map's view where the form has it. A Save
  // never leaves the field, so each save reads it too.
  //
  // Mutation that turns it red: drop the blur read from one axis of the plan's
  // place fields or the place sheet, make a blur write back when nothing was
  // read (drop the `if (settled)`), drop `settleCoordinates` from a form's
  // save, or stop passing `mapView` to `coordinateEntry` or from MapScreen to
  // the sheet.
  it("read a grid reference on leaving and on save, against the map's view", () => {
    const read = (f: string) =>
      readFileSync(join(SRC, f), "utf8").replace(/\s+/g, "");
    const count = (f: string, pattern: RegExp) =>
      read(f).match(pattern)?.length ?? 0;
    const plan = "plans/PlanPlaceFields.tsx";
    for (const axis of ["latitude", "longitude"]) {
      expect(
        count(
          plan,
          new RegExp(`coordinateEntry\\([^)]*"${axis}",values,view\\)`, "g"),
        ),
        axis,
      ).toBe(1);
      expect(
        count(
          "places/PlaceEditSheet.tsx",
          new RegExp(`enterCoordinate\\("${axis}",`, "g"),
        ),
        axis,
      ).toBe(1);
    }
    // One blur per axis, each writing only when a point was read.
    expect(
      count(
        plan,
        /constsettled=settleCoordinates\(values,view\);if\(settled\)set\(settled\);/g,
      ),
    ).toBe(2);
    expect(
      count("places/PlaceEditSheet.tsx", /if\(settleOnBlur\(\)\)return;/g),
    ).toBe(2);
    for (const f of [
      "places/PlaceEditSheet.tsx",
      "plans/PlanNewPlaceSheet.tsx",
      "plans/PlanItemSheet.tsx",
    ])
      expect(count(f, /settleCoordinates\(/g), f).toBeGreaterThanOrEqual(1);
    expect(
      /coordinateEntry\(text,axis,\{[^}]*\},pointOrMap,?\)/.test(
        read("places/PlaceEditSheet.tsx"),
      ),
    ).toBe(true);
    expect(read("map/MapScreen.tsx").includes("mapView={viewportBbox}")).toBe(
      true,
    );
  });
});
