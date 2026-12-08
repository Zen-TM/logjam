import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ProfileChart } from "./ProfileChart";

/**
 * A phone's swipe over a profile chart must scroll the panel it sits in, as a
 * swipe over Logjam GPS's chart does, while a sideways drag still scrubs.
 * `touch-action: pan-y` is what hands the vertical axis to the browser; with
 * `none` every swipe over a chart is a scrub and the panel cannot be scrolled
 * from it. jsdom has no touch scrolling, so this reads the stylesheet.
 *
 * Mutation that turns it red: set `.chart`'s `touch-action` back to `none`
 * (what it was), delete the declaration, or drop `data-no-sheet-drag` from the svg.
 */
const css = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "ProfileChart.module.css"),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//g, "");

describe("the profile chart leaves vertical swipes to the page", () => {
  it("is touch-action: pan-y", () => {
    const chart = [...css.matchAll(/\.chart\s*\{([^{}]*)\}/g)];
    expect(chart).toHaveLength(1);
    expect(chart[0]![1]).toMatch(/touch-action:\s*pan-y\s*;/);
  });

  it("is marked data-no-sheet-drag, so a bottom sheet does not drag under a scrub", () => {
    render(
      <ProfileChart
        series={{
          points: [
            { x: 0, value: 1 },
            { x: 10, value: 3 },
          ],
          min: 1,
          max: 3,
        }}
        formatValue={String}
        formatX={String}
        label="Height"
        color="#000"
      />,
    );
    expect(screen.getByRole("img").hasAttribute("data-no-sheet-drag")).toBe(
      true,
    );
  });
});
