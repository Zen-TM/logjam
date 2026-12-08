import { describe, expect, it } from "vitest";
import { hasNoCloseOnPhone, PANEL_TITLES, type PanelId } from "./panels";

// Mutation: drop "trip-detail" from NO_CLOSE_ON_PHONE (a trip's page then wears
// a × beside its back arrow), or add "plan-detail" (a plan's page loses the ×
// the Plans page under it has).
describe("hasNoCloseOnPhone", () => {
  const NO_CLOSE: PanelId[] = [
    "places",
    "logs",
    "ways",
    "place-detail",
    "trip-detail",
    "way-detail",
  ];
  const panels = Object.keys(PANEL_TITLES) as PanelId[];

  it("covers the panels PanelId declares", () => {
    expect(panels.length).toBeGreaterThan(NO_CLOSE.length);
  });

  it.each(panels)("%s", (panel) => {
    expect(hasNoCloseOnPhone(panel)).toBe(NO_CLOSE.includes(panel));
  });

  it("is false with no panel open", () => {
    expect(hasNoCloseOnPhone(null)).toBe(false);
  });
});
