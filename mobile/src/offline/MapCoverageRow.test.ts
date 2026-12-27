import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { coverageSubtitle } from "./coverageSubtitle";

describe("coverageSubtitle", () => {
  // Mutation: return the online sentence when offline, and the dimmed row
  // gives no reason.
  it("says why the row is dim when there is no connection", () => {
    expect(coverageSubtitle(false, "Topo")).toContain("Needs a connection");
    expect(coverageSubtitle(true, "Topo")).not.toContain("Needs a connection");
  });
  // Mutation: drop the "No offline map" sentence from either branch.
  it("always says what is missing, and names the basemap while online", () => {
    expect(coverageSubtitle(true, "Topo")).toBe(
      "No offline map for this area · Topo",
    );
    expect(coverageSubtitle(true, undefined)).toBe(
      "No offline map for this area",
    );
    expect(coverageSubtitle(false, "Topo")).toMatch(
      /^No offline map for this area/,
    );
  });
});

// The component itself draws with no renderer in this suite, so its shape is
// read from source. Mutation: put a `<Button` or `CardActions` back in the
// row's footer, or draw the subtitle without `coverageSubtitle`.
describe("MapCoverageRow", () => {
  it("is one pressable card row whose subtitle is coverageSubtitle", () => {
    const source = readFileSync(
      new URL("./MapCoverageRow.tsx", import.meta.url),
      "utf8",
    );
    expect(source).not.toMatch(/<Button|CardActions/);
    expect(source).toContain(
      "subtitle={coverageSubtitle(online, basemapName)}",
    );
    expect(source).toMatch(/disabled=\{!online\}/);
  });
});

// Mutation: read `readBasemapPreference()` in the row (or leave `bbox` out of
// the view), and a place outside NSW names, and is checked against the saves of,
// a SIX sheet that covers none of that ground.
describe("MapCoverageRow's basemap", () => {
  it("is the stored pick as drawn over the row's own ground", () => {
    const source = readFileSync(
      new URL("./MapCoverageRow.tsx", import.meta.url),
      "utf8",
    );
    expect(source).toContain("readEffectiveBasemap(boundsView(bbox))");
    // Mutation: filter `artifacts` by `logicalKey` in the row, and a vector
    // clip of another archive reads the place as covered.
    expect(source).toContain("heldBasemapIn(drawnArtifacts, basemapId, bbox)");
    expect(source).not.toContain("readBasemapPreference");
  });
});
