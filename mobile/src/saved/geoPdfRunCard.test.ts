import { describe, expect, it } from "vitest";
import { SAVED_CATEGORIES } from "./savedKeys";
import { geoPdfRunSubtitle, showsGeoPdfRunCard } from "./geoPdfRunCard";

describe("showsGeoPdfRunCard", () => {
  it("shows on the GeoPDF tab only", () => {
    const shown = [...SAVED_CATEGORIES, "all" as const].filter(
      showsGeoPdfRunCard,
    );
    expect(shown).toEqual(["geoPdf"]);
  });
});

describe("geoPdfRunSubtitle", () => {
  // Mutation: wrap the estimate in another "about", and the card reads
  // "about about 2 min" (formatMinutes already says "about").
  it("says the estimate once", () => {
    expect(
      geoPdfRunSubtitle("Building the zoomed-out levels", {
        fraction: 0.17,
        estimate: { seconds: 120 },
      }),
    ).toBe("Building the zoomed-out levels · 17% · about 2 min");
    expect(geoPdfRunSubtitle("Reading the map", { fraction: null })).toBe(
      "Reading the map",
    );
    expect(geoPdfRunSubtitle("Reading the map", { fraction: 0 })).toBe(
      "Reading the map · 0%",
    );
  });
});
