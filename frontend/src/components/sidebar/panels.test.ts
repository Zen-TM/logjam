import { describe, expect, it } from "vitest";
import { hasNoCloseOnPhone, PANEL_TITLES, type PanelId } from "./panels";

// On a phone every page is left by the tab bar or its back arrow; only an
// armed drawing tool, a card over the map, keeps its ×. Mutation: make
// `hasNoCloseOnPhone` list ids again and leave one out (a More destination, or
// a plan's page, then wears a × beside its back arrow), or drop the drawing
// tools from the exception (Measure then has no way out but a tab).
describe("hasNoCloseOnPhone", () => {
  const KEEPS_CLOSE: PanelId[] = ["way-draw", "measure"];
  const panels = Object.keys(PANEL_TITLES) as PanelId[];

  it("covers the panels PanelId declares", () => {
    expect(panels.length).toBeGreaterThan(KEEPS_CLOSE.length);
  });

  it.each(panels)("%s", (panel) => {
    expect(hasNoCloseOnPhone(panel)).toBe(!KEEPS_CLOSE.includes(panel));
  });

  it("is false with no panel open", () => {
    expect(hasNoCloseOnPhone(null)).toBe(false);
  });
});
