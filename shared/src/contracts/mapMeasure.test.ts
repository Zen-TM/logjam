import { describe, expect, it } from "vitest";

import { MAP_SNAP_OPTIONS, mapSnapButtonLabel } from "./mapMeasure.js";

describe("mapSnapButtonLabel", () => {
  // Mutation: return the bare "Snap to" whatever the mode, or key two modes to
  // one word; the button then hides the remembered choice again.
  it("names every mode differently, so the folded picker still says what is on", () => {
    const labels = MAP_SNAP_OPTIONS.map((option) =>
      mapSnapButtonLabel(option.value),
    );
    expect(labels).toHaveLength(4);
    expect(new Set(labels).size).toBe(4);
  });
});
