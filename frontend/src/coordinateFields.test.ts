import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Every form that takes a point has ONE Position field (`PositionField`,
// `ui/TextField.tsx`) and reads its text with `readPosition` or
// `positionWords` (shared/src/coordinates.ts, planItemEdit.ts), never as a
// number of its own, so a grid reference, a swapped pair or a short reference
// reads the way the search box reads it.
//
// Mutation that turns it red: put a Latitude and Longitude pair back in any of
// these forms, drop `<PositionField` from one, or save from `Number(position)`
// (drop the read) in place of the shared reader.
const SRC = dirname(fileURLToPath(import.meta.url));
const source = (f: string) => readFileSync(join(SRC, f), "utf8");
const tsx = () =>
  readdirSync(SRC, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith(".tsx") && !f.includes(".test."));
const STALE =
  /label=(?:"(?:Latitude|Longitude)"|\{[^}]*\b(?:latitude|longitude|itemLatitude|itemLongitude)\b[^}]*\})/;
const squash = (f: string) => source(f).replace(/\s+/g, "");

// Each form and what it calls to read the field.
const FORMS: Record<string, RegExp> = {
  "components/dialogs/PlaceDialog.tsx": /readPosition\(position,reference\)/,
  "components/dialogs/TripLogDialog.tsx":
    /readPosition\(creating\.position,mapView\)/,
  "components/dialogs/UnifiedImportDialog.tsx":
    /readPosition\(f\.position,mapView\)/,
  "components/sidebar/panels/PlacePointsSection.tsx":
    /readPosition\(position,reference\)/,
  "components/plans/PlanPlaceFields.tsx":
    /set\(positionWords\(text,reference\)\)/,
};

describe("Position fields", () => {
  it("are in every form that takes a point, and no other", () => {
    const users = tsx().filter((f) => /<PositionField\b/.test(source(f)));
    expect(users.sort()).toEqual(Object.keys(FORMS).sort());
  });

  it("read their text through the shared reader", () => {
    for (const [f, reads] of Object.entries(FORMS))
      expect(squash(f), f).toMatch(reads);
  });

  it("leave no Latitude or Longitude field in a form", () => {
    // Not vacuous: the pattern reads the labels it guards against.
    for (const label of [
      'label="Latitude"',
      "label={copy.itemLongitude}",
      "label={PLACE_FORM.copy.latitude}",
    ])
      expect(STALE.test(label), label).toBe(true);
    expect(tsx().length).toBeGreaterThan(50);
    expect(tsx().filter((f) => STALE.test(source(f)))).toEqual([]);
  });

  // A short grid reference reads where the form is: an edit at the point it
  // opened with, an add at the map. The plan dialogs hand their point, App
  // hands the map's bounds down to each dialog and, through SidebarPanel, to
  // the panels that mount a trip form.
  // Mutation: delete `reference={mapView}` from a form's PositionField, and a
  // short reference typed there reads against nothing, so it is refused.
  it("read a short reference against the form's point or the map", () => {
    const count = (f: string, pattern: RegExp) =>
      squash(f).match(pattern)?.length ?? 0;
    expect(
      count("components/dialogs/PlaceDialog.tsx", /reference=\{reference\}/g),
    ).toBe(1);
    for (const f of [
      "components/plans/PlanItemEditDialog.tsx",
      "components/plans/PlanNewPlaceDialog.tsx",
    ])
      expect(count(f, /reference=\{reference\}/g), f).toBe(1);
    expect(
      count("components/dialogs/TripLogDialog.tsx", /reference=\{mapView\}/g),
    ).toBe(1);
    expect(
      count(
        "components/dialogs/UnifiedImportDialog.tsx",
        /reference=\{mapView\}/g,
      ),
    ).toBe(1);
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
