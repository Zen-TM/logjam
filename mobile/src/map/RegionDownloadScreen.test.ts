import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The screen draws with no renderer in this suite, so the basemap it opens on
// is read from source. Mutation: fall back to a basemap id written in the
// screen, and a phone that opens on one map is offered another to save.
describe("RegionDownloadScreen's basemap", () => {
  it("is the map's, else the stored pick or default over the ground it opens on", () => {
    const source = readFileSync(
      new URL("./RegionDownloadScreen.tsx", import.meta.url),
      "utf8",
    ).replace(/\s+/g, " ");
    expect(source).toContain(
      "initialBasemapId ?? lastCamera?.basemapId ?? readEffectiveBasemap(pointBox(...startCenter))",
    );
  });
});
