import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { floatingPosition } from "./floating";

const viewport = { width: 1000, height: 800 };
const size = { width: 200, height: 300 };
const box = (top: number, left: number, width = 40, height = 40) => ({
  top,
  left,
  right: left + width,
  bottom: top + height,
});

describe("floatingPosition", () => {
  it("sits below the trigger, start-aligned, with the gap", () => {
    expect(
      floatingPosition(box(100, 100), size, viewport, "bottom-start"),
    ).toMatchObject({ top: 148, left: 100, side: "bottom" });
  });

  it("end-aligns to the trigger's right edge", () => {
    expect(
      floatingPosition(box(100, 500), size, viewport, "bottom-end"),
    ).toMatchObject({ top: 148, left: 340 });
  });

  it("flips above when there is no room below but room above", () => {
    expect(
      floatingPosition(box(600, 100), size, viewport, "bottom-start").top,
    ).toBe(292);
  });

  it("stays below and clamps when neither side has room", () => {
    // A 300px menu beside a trigger in a 360px-tall viewport: clamped, not flipped off-screen.
    expect(
      floatingPosition(
        box(160, 100),
        size,
        { width: 1000, height: 360 },
        "bottom-start",
      ).top,
    ).toBe(52);
  });

  it("opens beside a row and flips left against the right edge", () => {
    expect(
      floatingPosition(box(100, 400), size, viewport, "right-start").left,
    ).toBe(448);
    expect(
      floatingPosition(box(100, 900), size, viewport, "right-start").left,
    ).toBe(692);
  });

  it("never leaves the viewport margin", () => {
    expect(
      floatingPosition(box(10, 980), size, viewport, "bottom-start"),
    ).toMatchObject({ top: 58, left: 792 });
  });

  // Mutation that turns it red: drop the `viewport.height` bound on `maxHeight`.
  it("never caps a box taller than the viewport, even for an anchor scrolled out of sight", () => {
    const placed = floatingPosition(
      box(-500, 100),
      { width: 200, height: 2000 },
      viewport,
      "bottom-start",
      8,
      { capHeight: true },
    );
    expect(placed.maxHeight).toBe(viewport.height - 16);
  });

  // Mutation that turns it red: ignore `keep` (choose the side afresh each time).
  it("keeps the side it first chose when the box grows", () => {
    // Opened small below a trigger with room; grown too tall for below, there
    // is room above for it: still below (and clamped), never flipped.
    const first = floatingPosition(
      box(400, 100),
      { width: 200, height: 100 },
      viewport,
      "bottom-start",
    );
    expect(first.side).toBe("bottom");
    const grown = floatingPosition(
      box(400, 100),
      { width: 200, height: 380 },
      viewport,
      "bottom-start",
      8,
      { keep: first.side },
    );
    expect(grown.side).toBe("bottom");
    expect(grown.top).toBe(412); // clamped, still below the anchor top
    // The same growth with no memory flips above: the jump being prevented.
    expect(
      floatingPosition(
        box(400, 100),
        { width: 200, height: 380 },
        viewport,
        "bottom-start",
      ).side,
    ).toBe("top");
  });

  it("keeps a horizontal side too", () => {
    expect(
      floatingPosition(box(100, 400), size, viewport, "right-start", 8, {
        keep: "left",
      }),
    ).toMatchObject({ side: "left", left: 192 });
  });

  describe("capHeight", () => {
    it("caps the height to the room on the chosen side", () => {
      const placed = floatingPosition(
        box(400, 100),
        { width: 200, height: 700 },
        viewport,
        "bottom-start",
        8,
        { keep: "bottom", capHeight: true },
      );
      // 800 - 8 margin - 440 anchor bottom - 8 gap.
      expect(placed).toMatchObject({
        side: "bottom",
        top: 448,
        maxHeight: 344,
      });
    });

    it("sits above its anchor, flush to the margin, when capped there", () => {
      expect(
        floatingPosition(
          box(400, 100),
          { width: 200, height: 700 },
          viewport,
          "top-start",
          8,
          { capHeight: true },
        ),
      ).toMatchObject({ side: "top", top: 8, maxHeight: 384 });
    });

    it("takes the roomier side when neither holds the box", () => {
      expect(
        floatingPosition(
          box(600, 100),
          { width: 200, height: 700 },
          viewport,
          "bottom-start",
          8,
          { capHeight: true },
        ),
      ).toMatchObject({ side: "top", maxHeight: 584 });
    });

    it("is not applied unless asked, nor beside an anchor", () => {
      expect(
        floatingPosition(box(400, 100), size, viewport, "bottom-start")
          .maxHeight,
      ).toBeNull();
      expect(
        floatingPosition(box(400, 100), size, viewport, "right-start", 8, {
          capHeight: true,
        }).maxHeight,
      ).toBeNull();
    });
  });
});

// WCAG 1.4.13 (hoverable): the tooltip's `::before` covers the gap
// `floatingPosition` leaves (8px = `--space-1`), so a slow pointer crossing it
// is off both the control nor the tip. Browser-checked: without it
// the tip closed when the crossing took over 150ms.
// Mutation that turns it red: delete the `.tip::before` rule in Tooltip.module.css.
describe("Tooltip bridges its gap", () => {
  const css = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "Tooltip.module.css"),
    "utf8",
  );

  it("pads the tip by the gap on every side, and does not clip it", () => {
    expect(css).toMatch(
      /\.tip::before\s*{[^}]*inset:\s*calc\(-1 \* var\(--space-1\)\)/,
    );
    expect(css).toMatch(/\.tip\s*{\s*overflow:\s*visible/);
    expect(
      floatingPosition(box(100, 100), size, viewport, "bottom-start").top -
        box(100, 100).bottom,
    ).toBe(8);
  });
});
