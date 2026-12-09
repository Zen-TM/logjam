import { describe, expect, it } from "vitest";
import { KEEP_CLEAR_MARGIN_PX, liftToClearPanel } from "./keepPointClear";

describe("liftToClearPanel", () => {
  // Mutation: drop the `room <= 0` return and the full-panel cases are red;
  // return `pointY - panelTop` (no margin) and the first case is red; return
  // `pointY - panelTop + margin` unclamped and the visible-point cases move
  // the map when they must not.
  it("lifts a covered point to a margin above the panel's top", () => {
    const lift = liftToClearPanel(700, 500);
    expect(lift).toBe(700 - (500 - KEEP_CLEAR_MARGIN_PX));
    // After the lift the point is above the panel, not on its edge.
    expect(700 - lift).toBeLessThan(500);
  });

  it("leaves a point that is already clear of the panel alone", () => {
    expect(liftToClearPanel(300, 500)).toBe(0);
    // Exactly a margin above: clear, so no move.
    expect(liftToClearPanel(500 - KEEP_CLEAR_MARGIN_PX, 500)).toBe(0);
    // A panel that fills the screen up to the map's top leaves no strip to
    // lift into: never push a visible point off the top.
    expect(liftToClearPanel(5, 10)).toBe(0);
    expect(liftToClearPanel(200, 0)).toBe(0);
  });

  it("lifts a point inside the margin above the panel's top", () => {
    expect(liftToClearPanel(495, 500)).toBeGreaterThan(0);
  });

  it("keeps a covered point on a short screen in view", () => {
    // 20 px of map above the panel: the margin halves, the point lands at 10.
    expect(500 - liftToClearPanel(500, 20)).toBe(10);
  });

  // Mutation: measure the map's top from 0 instead of `mapTop` and the
  // offset case is red.
  it("measures against the map's own top", () => {
    expect(liftToClearPanel(700, 500, 100)).toBe(liftToClearPanel(600, 400));
    expect(liftToClearPanel(150, 100, 100)).toBe(0);
  });
});
