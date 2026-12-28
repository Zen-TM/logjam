import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Every form that takes a point has ONE Position field (`PositionField`,
// `ui/PositionField.tsx`) and reads its text with `readPosition` or
// `positionWords` (shared/src/coordinates.ts, planItemEdit.ts), never as a
// number of its own, so a grid reference, a swapped pair or a short reference
// reads the way the search box reads it.
//
// Mutation that turns it red: put a Latitude and Longitude pair back in either
// form, drop `<PositionField` from one, or save from `Number(position)` (drop
// the read) in place of the shared reader.
const SRC = dirname(fileURLToPath(import.meta.url));
const source = (f: string) => readFileSync(join(SRC, f), "utf8");
const STALE =
  /label=(?:"(?:Latitude|Longitude)"|\{[^}]*\b(?:latitude|longitude|itemLatitude|itemLongitude)\b[^}]*\})/;
const squash = (f: string) => source(f).replace(/\s+/g, "");
const tsx = () =>
  readdirSync(SRC, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith(".tsx") && !f.includes(".test."));

// Each form and what it calls to read the field.
const FORMS: Record<string, RegExp> = {
  "places/PlaceEditSheet.tsx": /readPosition\(positionShown,reference\)/,
  "places/PlacePointsSection.tsx": /readPosition\(position,reference\)/,
  "plans/PlanPlaceFields.tsx": /set\(positionWords\(text,reference\)\)/,
};

describe("Position fields", () => {
  it("are in every form that takes a point, and no other", () => {
    const users = tsx().filter(
      (f) => /<PositionField\b/.test(source(f)) && f !== "ui/PositionField.tsx",
    );
    expect(users.sort()).toEqual(Object.keys(FORMS).sort());
  });

  it("read their text through the shared reader", () => {
    for (const [f, reads] of Object.entries(FORMS))
      expect(squash(f), f).toMatch(reads);
  });

  // Mutation: drop the button from either form, or make `onPickOnMap` optional
  // again, so a host can leave it out without the typecheck saying so.
  it("offer Select on map, wherever the form is opened", () => {
    for (const f of Object.keys(FORMS))
      expect(squash(f), f).toContain("label={PLACE_FORM.copy.selectOnMap}");
    expect(tsx().filter((f) => /onPickOnMap\?:/.test(source(f)))).toEqual([]);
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
  // opened with, an add at the map (MapScreen hands the sheet its viewport).
  // Mutation: delete `mapView={viewportBbox}` from MapScreen (or the same prop
  // from PlacesScreen), and a short reference typed into
  // a new place reads against nothing, so it is refused.
  it("read a short reference against the form's point or the map", () => {
    expect(squash("map/MapScreen.tsx")).toContain("mapView={viewportBbox}");
    expect(squash("places/PlaceEditSheet.tsx")).toContain(
      "constreference=place?pointBox(place.longitude,place.latitude):mapView;",
    );
    expect(squash("plans/PlanItemSheet.tsx")).toContain(
      "reference={pointBox(item.longitude,item.latitude)}",
    );
    expect(squash("plans/PlanNewPlaceSheet.tsx")).toContain(
      "reference={reference}",
    );
    expect(squash("places/PlaceEditSheet.tsx")).toContain(
      "reference={reference}",
    );
    // The Places page opens the sheet for a new place with no map beside it: it
    // hands over the map's last view (or the home region's).
    expect(squash("places/PlacesScreen.tsx")).toContain(
      "mapView={mapViewNow()}",
    );
  });
});
