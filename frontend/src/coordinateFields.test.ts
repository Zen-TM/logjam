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
  new RegExp(`coordinateEntry\\([^)]*"${axis}"|axis:"${axis}"`).test(
    text.replace(/\s+/g, ""),
  );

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
  // short one is read against the map's view where the form has it.
  //
  // Mutation that turns it red: drop the `onBlur` from one axis of the trip
  // dialog's or the import dialog's new place fields (or `enterCoordinate`
  // from `NumberField`'s blur), or stop passing `mapView` to `coordinateEntry`
  // or from App to a dialog.
  it("read a grid reference on leaving, against the map's view", () => {
    const read = (f: string) =>
      readFileSync(join(SRC, f), "utf8").replace(/\s+/g, "");
    for (const f of [
      "components/dialogs/TripLogDialog.tsx",
      "components/dialogs/UnifiedImportDialog.tsx",
    ])
      for (const axis of ["latitude", "longitude"]) {
        // One call on change, one on blur, both with the view.
        const calls = read(f).match(
          new RegExp(`coordinateEntry\\([^)]*"${axis}",[^)]*mapView,?\\)`, "g"),
        );
        expect(calls?.length, `${f}: ${axis}`).toBe(2);
      }
    expect(read("ui/TextField.tsx")).toMatch(
      /onBlur=\{[^]*enterCoordinate\(coordinate,value,onChange\)/,
    );
    expect(
      read("components/dialogs/PlaceDialog.tsx").match(/view:mapView/g),
    ).toHaveLength(2);
    // App holds the map's bounds and hands them to each dialog it mounts.
    expect(
      read("components/App.tsx").match(/mapView=\{mapBounds\}/g),
    ).toHaveLength(4);
  });
});
