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
  // short one is read against the map's view where the form has it. A Save or
  // an Enter never leaves the field, so each submit reads it too.
  //
  // Mutation that turns it red: drop the `onBlur` from one axis of the trip
  // dialog's or the import dialog's new place fields (or `settleCoordinates`
  // from `NumberField`'s blur), drop `settleCoordinates` from a form's submit,
  // or stop passing `mapView` to `coordinateEntry` or from App to a dialog or
  // panel.
  it("read a grid reference on leaving and on submit, against the map's view", () => {
    const read = (f: string) =>
      readFileSync(join(SRC, f), "utf8").replace(/\s+/g, "");
    const count = (f: string, pattern: RegExp) =>
      read(f).match(pattern)?.length ?? 0;
    for (const f of [
      "components/dialogs/TripLogDialog.tsx",
      "components/dialogs/UnifiedImportDialog.tsx",
    ])
      for (const axis of ["latitude", "longitude"])
        expect(
          count(
            f,
            new RegExp(
              `coordinateEntry\\([^)]*"${axis}",[^)]*mapView,?\\)`,
              "g",
            ),
          ),
          `${f}: ${axis}`,
        ).toBe(1);
    // The blur of each axis, and (trip dialog) the create-place submit.
    expect(
      count(
        "components/dialogs/UnifiedImportDialog.tsx",
        /settleCoordinates\(f,mapView\)/g,
      ),
    ).toBe(3); // each axis's blur, and `settledForm` for Import
    expect(
      count(
        "components/dialogs/TripLogDialog.tsx",
        /settleCoordinates\(creating,mapView\)|settleCoordinates\(prev,mapView\)/g,
      ),
    ).toBe(3);
    expect(read("ui/TextField.tsx")).toMatch(
      /settleCoordinates\(coordinate\.fields,coordinate\.view\)/,
    );
    for (const f of [
      "components/dialogs/PlaceDialog.tsx",
      "components/plans/PlanNewPlaceDialog.tsx",
      "components/plans/PlanItemEditDialog.tsx",
    ])
      expect(count(f, /settleCoordinates\(/g), f).toBe(1);
    expect(
      count("components/dialogs/PlaceDialog.tsx", /view:pointOrMap/g),
    ).toBe(2);
    // App holds the map's bounds and hands them down: to each dialog it
    // mounts, and through SidebarPanel to the panels that mount a trip form.
    expect(count("components/App.tsx", /mapView=\{mapBounds\}/g)).toBe(5);
    expect(
      count("components/sidebar/SidebarPanel.tsx", /mapView=\{mapView\}/g),
    ).toBe(3);
    expect(
      count(
        "components/sidebar/panels/TripLogsPanel.tsx",
        /mapView=\{mapView\}/g,
      ),
    ).toBe(2);
    for (const f of [
      "components/sidebar/panels/TripDetailPanel.tsx",
      "components/sidebar/panels/PlaceDetailPanel.tsx",
    ])
      expect(count(f, /mapView=\{mapView\}/g), f).toBe(1);
  });
});
