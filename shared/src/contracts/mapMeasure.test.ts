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
    // Mutation: spell the button's words apart from the options' and the chip
    // and the button name a mode differently.
    MAP_SNAP_OPTIONS.forEach((option, i) =>
      expect(labels[i]).toContain(option.label),
    );
    // The longest must fit Logjam GPS's action row on a Galaxy S9, where
    // "Snap to trails & creeks" (23) wrapped the close button onto its own line.
    expect(Math.max(...labels.map((l) => l.length))).toBeLessThanOrEqual(15);
  });
});
