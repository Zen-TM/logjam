import { describe, expect, it } from "vitest";
import {
  clampView,
  contentHeight,
  layoutPages,
  MAX_ZOOM,
  PAGE_GAP,
  currentPage,
  pagesInView,
  sharpParts,
  stepPage,
  wholePage,
  zoomAt,
} from "./pdfLayout";

const stage = { width: 400, height: 800 };
// 400 × 600 on the stage each, at two dp a point.
const pages = Array.from({ length: 5 }, () => ({
  widthPt: 200,
  heightPt: 300,
}));
const boxes = layoutPages(pages, stage.width);
const height = contentHeight(boxes);

describe("a PDF's pages in the viewer", () => {
  it("stacks them at the stage's width", () => {
    expect(boxes.map((box) => box.top).slice(0, 3)).toEqual([
      0,
      600 + PAGE_GAP,
      1200 + 2 * PAGE_GAP,
    ]);
    expect(height).toBe(5 * 600 + 4 * PAGE_GAP);
  });

  // Mutation: drop either bound, and a drag leaves the pages behind.
  it("keeps the pages on the stage, a short one in the middle", () => {
    expect(clampView({ x: 50, y: 90, scale: 1 }, stage, height)).toEqual({
      x: 0,
      y: 0,
      scale: 1,
    });
    expect(clampView({ x: -9e9, y: -9e9, scale: 2 }, stage, height)).toEqual({
      x: -400,
      y: 800 - 2 * height,
      scale: 2,
    });
    expect(clampView({ x: 0, y: -50, scale: 1 }, stage, 600).y).toBe(100);
    expect(clampView({ x: 0, y: 0, scale: 99 }, stage, height).scale).toBe(
      MAX_ZOOM,
    );
  });

  // Mutation: scale about the corner, and what was pinched slides away.
  it("zooms about the point under the fingers", () => {
    const at = { x: 100, y: 300 };
    const before = { x: -20, y: -500, scale: 1.5 };
    const after = zoomAt(before, 4, at);
    for (const axis of ["x", "y"] as const)
      expect((at[axis] - after[axis]) / after.scale).toBeCloseTo(
        (at[axis] - before[axis]) / before.scale,
      );
  });

  it("knows which pages show, and which is in the middle", () => {
    expect(pagesInView(boxes, { x: 0, y: 0, scale: 1 }, stage)).toEqual({
      first: 0,
      last: 1,
    });
    const second = { x: 0, y: -boxes[1].top * 4, scale: 4 };
    expect(pagesInView(boxes, second, stage)).toEqual({ first: 1, last: 1 });
    expect(currentPage(boxes, second, stage)).toBe(1);
  });

  // Mutation: bring a page's top to the stage's top whatever its height, and
  // Previous sticks on landscape pages while Next skips every other one.
  it.each([
    ["upright", 300],
    ["landscape", 140],
  ])("steps through every %s page and back", (_name, heightPt) => {
    const all = layoutPages(
      Array.from({ length: 6 }, () => ({ widthPt: 200, heightPt })),
      stage.width,
    );
    let view = clampView({ x: 0, y: 0, scale: 1 }, stage, contentHeight(all));
    const walk = (by: 1 | -1) => {
      const seen = [currentPage(all, view, stage)];
      for (let i = 0; i < 9; i++) {
        view = stepPage(all, view, stage, by);
        const page = currentPage(all, view, stage);
        if (page !== seen.at(-1)) seen.push(page);
      }
      return seen;
    };
    expect(walk(1)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(walk(-1)).toEqual([5, 4, 3, 2, 1, 0]);
  });
});

describe("what is drawn", () => {
  it("draws nothing extra at zoom 1", () => {
    expect(sharpParts(boxes, { x: 0, y: 0, scale: 1 }, stage, 3)).toEqual([]);
  });

  // Mutation: measure the region from the page's top, as the screen does, and
  // the zoomed text is another part of the page (PDF points run bottom up).
  it("draws the part on the stage, never more pixels than the stage has", () => {
    // Zoom 4, 100 dp across and 200 down the first page.
    const [part, ...rest] = sharpParts(
      boxes,
      { x: -400, y: -800, scale: 4 },
      stage,
      3,
    );
    expect(rest).toEqual([]);
    expect(part).toEqual({
      page: 0,
      left: 100,
      top: 200,
      width: 100,
      height: 200,
      rect: { x0: 50, x1: 100, y1: 200, y0: 100 },
      pxWidth: 1200,
      pxHeight: 2400,
    });
  });

  it("draws both pages across a gap", () => {
    const parts = sharpParts(
      boxes,
      { x: 0, y: -(600 - 200) * 2, scale: 2 },
      stage,
      1,
    );
    expect(parts.map(({ page, height }) => [page, height])).toEqual([
      [0, 200],
      [1, 200 - PAGE_GAP],
    ]);
    expect(parts[1].rect.y1).toBe(300);
  });

  // Mutation: drop the pixel cap, and one very long page asks the phone for a
  // picture it has no memory for.
  it("caps a very long page, and sharpens it at zoom 1 instead", () => {
    const long = layoutPages([{ widthPt: 200, heightPt: 20_000 }], 400);
    const whole = wholePage(long[0], 0, 400, 3);
    expect(whole.pxWidth * whole.pxHeight).toBeLessThan(8_100_000);
    expect(
      sharpParts(long, { x: 0, y: 0, scale: 1 }, stage, 3)[0].pxWidth,
    ).toBe(1200);
  });
});
