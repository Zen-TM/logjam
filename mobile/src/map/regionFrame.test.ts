import { NSW_REGION, setDisplayUnits, SIM_UTAH, WORLD } from "@logjam/shared";
import { describe, expect, it } from "vitest";

import {
  startBox,
  startPicks,
  MIN_FRAME_PX,
  bboxToFrame,
  defaultFrameInsets,
  defaultPreviewFor,
  detailLabel,
  frameToBbox,
  metresPerPixel,
  moveFrameEdge,
  savesAMap,
  startingArea,
  type FrameInsets,
  type FrameViewport,
} from "./regionFrame";

const VIEW: FrameViewport = {
  north: -33.6,
  south: -33.8,
  east: 150.5,
  west: 150.1,
  width: 400,
  height: 800,
};

describe("frameToBbox", () => {
  it("a full-bleed frame is the whole viewport", () => {
    const bbox = frameToBbox(VIEW, { top: 0, right: 0, bottom: 0, left: 0 });
    expect(bbox.west).toBeCloseTo(VIEW.west, 9);
    expect(bbox.east).toBeCloseTo(VIEW.east, 9);
    expect(bbox.north).toBeCloseTo(VIEW.north, 9);
    expect(bbox.south).toBeCloseTo(VIEW.south, 9);
  });

  it("maps longitude linearly in x", () => {
    const bbox = frameToBbox(VIEW, {
      top: 0,
      right: 100,
      bottom: 0,
      left: 100,
    });
    expect(bbox.west).toBeCloseTo(150.2, 9);
    expect(bbox.east).toBeCloseTo(150.4, 9);
  });

  it("maps latitude through Mercator, not through degrees", () => {
    // Halfway down the screen is NOT the degree midpoint — it is the midpoint in
    // Mercator y. At this latitude the difference is small but real, and using
    // degrees would skew every framed box.
    const bbox = frameToBbox(VIEW, { top: 400, right: 0, bottom: 0, left: 0 });
    const degreeMidpoint = (VIEW.north + VIEW.south) / 2;
    expect(bbox.north).not.toBe(degreeMidpoint);
    expect(bbox.north).toBeCloseTo(degreeMidpoint, 3);
    // Southern hemisphere: Mercator stretches toward the pole, so the screen's
    // midpoint sits slightly SOUTH of the degree midpoint.
    expect(bbox.north).toBeLessThan(degreeMidpoint);
  });

  it("keeps the box ordered for any inset", () => {
    const bbox = frameToBbox(VIEW, {
      top: 300,
      right: 150,
      bottom: 200,
      left: 50,
    });
    expect(bbox.west).toBeLessThan(bbox.east);
    expect(bbox.south).toBeLessThan(bbox.north);
  });
});

describe("bboxToFrame", () => {
  const expectInsets = (actual: FrameInsets, expected: FrameInsets) => {
    expect(actual.top).toBeCloseTo(expected.top, 6);
    expect(actual.right).toBeCloseTo(expected.right, 6);
    expect(actual.bottom).toBeCloseTo(expected.bottom, 6);
    expect(actual.left).toBeCloseTo(expected.left, 6);
  };

  it("round-trips every frame back through frameToBbox", () => {
    // The property that matters: re-opening the picker puts the handles exactly
    // where the user left them, not approximately.
    for (const frame of [
      { top: 0, right: 0, bottom: 0, left: 0 },
      { top: 100, right: 50, bottom: 200, left: 80 },
      { top: 400, right: 0, bottom: 300, left: 120 },
      defaultFrameInsets(VIEW),
    ]) {
      expectInsets(bboxToFrame(VIEW, frameToBbox(VIEW, frame)), frame);
    }
  });

  it("inverts the Mercator mapping, not a linear one in degrees", () => {
    // The degree midpoint sits at a different pixel than the Mercator midpoint;
    // an inverse written in degrees would land the handle in the wrong place.
    const degreeMidpoint = (VIEW.north + VIEW.south) / 2;
    const frame = bboxToFrame(VIEW, { ...VIEW, north: degreeMidpoint });
    expect(frame.top).not.toBeCloseTo(VIEW.height / 2, 6);
    expect(frame.top).toBeCloseTo(VIEW.height / 2, 0);
  });

  it("clamps a bbox that overflows the viewport to a full-bleed frame", () => {
    const frame = bboxToFrame(VIEW, {
      west: VIEW.west - 1,
      east: VIEW.east + 1,
      south: VIEW.south - 1,
      north: VIEW.north + 1,
    });
    expectInsets(frame, { top: 0, right: 0, bottom: 0, left: 0 });
  });

  it("keeps the frame at least MIN_FRAME_PX when the bbox is tiny", () => {
    const speck = { west: 150.3, east: 150.3, south: -33.7, north: -33.7 };
    const frame = bboxToFrame(VIEW, speck);
    expect(VIEW.width - frame.left - frame.right).toBeGreaterThanOrEqual(
      MIN_FRAME_PX,
    );
    expect(VIEW.height - frame.top - frame.bottom).toBeGreaterThanOrEqual(
      MIN_FRAME_PX,
    );
  });

  it("keeps the frame on screen when the bbox is entirely outside the view", () => {
    // Clamping each inset independently against the full extent would let the
    // two edges of an axis cross and produce a negative-width frame.
    const frame = bboxToFrame(VIEW, {
      west: VIEW.east + 1,
      east: VIEW.east + 2,
      south: VIEW.south - 2,
      north: VIEW.south - 1,
    });
    expect(frame.left).toBeGreaterThanOrEqual(0);
    expect(frame.right).toBeGreaterThanOrEqual(0);
    expect(VIEW.width - frame.left - frame.right).toBeGreaterThanOrEqual(
      MIN_FRAME_PX,
    );
    expect(VIEW.height - frame.top - frame.bottom).toBeGreaterThanOrEqual(
      MIN_FRAME_PX,
    );
  });

  it("falls back to the opening frame on a viewport with no extent", () => {
    // The map has not settled; there is no mapping to invert yet.
    const flat: FrameViewport = { ...VIEW, north: -33.7, south: -33.7 };
    expectInsets(bboxToFrame(flat, VIEW), defaultFrameInsets(flat));
  });
});

describe("moveFrameEdge", () => {
  const size = { width: 400, height: 800 };
  const frame: FrameInsets = { top: 100, right: 50, bottom: 100, left: 50 };

  it("moves only the dragged edge — any aspect ratio is reachable", () => {
    const tall = moveFrameEdge(frame, "left", 120, size);
    expect(tall).toEqual({ ...frame, left: 170 });
    // Dragging the bottom edge 200 px down consumes the whole 100 px inset and
    // stops at the view edge.
    const wide = moveFrameEdge(frame, "bottom", 200, size);
    expect(wide).toEqual({ ...frame, bottom: 0 });
  });

  it("a downward drag on the bottom edge grows the frame", () => {
    // Screen y increases downward, so the bottom INSET shrinks as the finger
    // moves down. Getting this sign wrong inverts the handle.
    const grown = moveFrameEdge(frame, "bottom", 40, size);
    expect(grown.bottom).toBe(60);
  });

  it("never shrinks below MIN_FRAME_PX", () => {
    const squeezed = moveFrameEdge(frame, "top", 10_000, size);
    expect(squeezed.top).toBe(size.height - frame.bottom - MIN_FRAME_PX);
    const remaining = size.height - squeezed.top - squeezed.bottom;
    expect(remaining).toBe(MIN_FRAME_PX);
  });

  it("never leaves the view", () => {
    expect(moveFrameEdge(frame, "left", -10_000, size).left).toBe(0);
    expect(moveFrameEdge(frame, "right", 10_000, size).right).toBe(0);
  });
});

describe("defaultFrameInsets", () => {
  it("leaves every handle on screen", () => {
    const size = { width: 400, height: 800 };
    const frame = defaultFrameInsets(size);
    expect(frame.left).toBeGreaterThan(0);
    expect(frame.top).toBeGreaterThan(0);
    expect(size.width - frame.left - frame.right).toBeGreaterThan(MIN_FRAME_PX);
    expect(size.height - frame.top - frame.bottom).toBeGreaterThan(
      MIN_FRAME_PX,
    );
  });
});

describe("metresPerPixel", () => {
  it("halves with each zoom level", () => {
    const z14 = metresPerPixel(-33.7, 14);
    const z15 = metresPerPixel(-33.7, 15);
    expect(z15).toBeCloseTo(z14 / 2, 6);
  });

  it("is about 2 m/px at z16 in the Blue Mountains", () => {
    expect(metresPerPixel(-33.7, 16)).toBeGreaterThan(1.7);
    expect(metresPerPixel(-33.7, 16)).toBeLessThan(2.1);
  });
});

describe("startingArea", () => {
  it("pads the bbox by 12% of its size on each side", () => {
    const [w, s, e, n] = startingArea([150, -34, 151, -33]);
    expect([w, s, e, n].map((v) => Number(v.toFixed(6)))).toEqual([
      149.88, -34.12, 151.12, -32.88,
    ]);
  });

  it("frames the plan's box, not the default inset, in a viewport", () => {
    const view = {
      west: 149.88,
      east: 151.12,
      north: -32.88,
      south: -34.12,
      width: 400,
      height: 800,
    };
    const frame = bboxToFrame(view, {
      west: 150,
      south: -34,
      east: 151,
      north: -33,
    });
    expect(frame.left).toBeCloseTo(400 * (0.12 / 1.24), 0);
    expect(frame.left).toBeLessThan(defaultFrameInsets(view).left);
  });
});

describe("detailLabel", () => {
  // Mutation: print the z-level ("z16") instead of the ground distance.
  it("names a level by the ground it resolves, never by its z-level", () => {
    expect(detailLabel(16, -33.5)).toBe("Fine, 2 m");
    expect(detailLabel(12, -33.5)).toBe("Overview, 32 m");
    expect(detailLabel(18, -33.5)).toBe("Finest, 0.5 m");
  });

  // Mutation: `detailLabel` writes `${rounded} m` again, or `formatGroundStep`
  // ignores the display units.
  it("names it in feet once the display units are imperial", () => {
    setDisplayUnits("imperial");
    try {
      expect(detailLabel(16, -33.5)).toBe("Fine, 6.5 ft");
      expect(detailLabel(12, -33.5)).toBe("Overview, 105 ft");
    } finally {
      setDisplayUnits("metric");
    }
  });
});

describe("the ground a save starts on", () => {
  // A plan's "Save an offline map of this area" opens the screen with only the
  // plan's bounds, while the camera fallback can sit anywhere.
  const PLAN_IN_NSW: [number, number, number, number] = [
    150.2, -33.8, 150.4, -33.6,
  ];
  const CAMERA_IN_PERTH: [number, number] = [115.86, -31.95];

  // Mutation: return the camera's point whatever the area (`startBox` reading
  // only `center`) and the first line goes red: the plan's area is framed, but
  // its maps are picked from where the map last was.
  it("is the plan's area when there is one, else the point the camera opens at", () => {
    expect(startBox(PLAN_IN_NSW, CAMERA_IN_PERTH)).toEqual({
      west: 150.2,
      south: -33.8,
      east: 150.4,
      north: -33.6,
    });
    expect(startBox(null, CAMERA_IN_PERTH)).toEqual({
      west: 115.86,
      south: -31.95,
      east: 115.86,
      north: -31.95,
    });
  });

  // Mutation: drop the "protomaps" case from `startPicks` and the third line
  // goes red; take no pick from the box (`slice(1, 1)`) and the others do.
  it("picks the first downloadable map of that ground, and nothing from the vector map", () => {
    const nsw = startBox(PLAN_IN_NSW, CAMERA_IN_PERTH);
    expect(startPicks(nsw, "osm-topo")).toEqual(["six-topo"]);
    expect(startPicks(nsw, "six-imagery")).toEqual(["six-imagery"]);
    expect(startPicks(nsw, "protomaps")).toEqual([]);
    expect(startPicks(startBox(null, CAMERA_IN_PERTH), "osm-topo")).toEqual([]);
  });
});

describe("the map previewed by default", () => {
  const offered = [{ id: "six-topo" }, { id: "six-imagery" }];
  const noVector = { ...SIM_UTAH, vector: null };

  // Mutation: return "protomaps" whatever the region (`vectorIn` left out), and
  // a save over a region with no vector archive previews a map that is not
  // available there.
  it("is the vector map where the region shown has an archive of it", () => {
    expect(defaultPreviewFor(NSW_REGION, offered)).toBe("protomaps");
    expect(defaultPreviewFor(noVector, offered)).toBe("six-topo");
    expect(defaultPreviewFor(null, offered)).toBe("six-topo");
  });

  // Mutation: leave `downloadable[0]?.id` out of `defaultPreviewFor`, and over
  // such ground the preview is the vector map that is not available there
  // while the ground still offers maps; return "" in place of the vector map
  // as the last resort, and over ground that offers none the preview has no
  // source at all.
  it("is the first map the ground offers to save, else the vector map, where the region has no vector archive", () => {
    expect(defaultPreviewFor(null, [{ id: "six-imagery" }])).toBe(
      "six-imagery",
    );
    expect(defaultPreviewFor(null, [])).toBe("protomaps");
  });
});

describe("the ground a save brings no map of", () => {
  const box = (west: number, south: number, east: number, north: number) => ({
    west,
    south,
    east,
    north,
  });

  // Mutation: return true, and an area outside NSW saves with nothing to see;
  // ask of the frame's centre alone, and a frame across the border is refused.
  it("is ground outside every region, and never a frame that reaches into one", () => {
    expect(savesAMap(box(150.1, -33.8, 150.5, -33.6))).toBe(true);
    // Hobart.
    expect(savesAMap(box(147.1, -43.0, 147.5, -42.7))).toBe(false);
    // Mostly Victoria, across the Murray at Albury.
    expect(savesAMap(box(146.7, -36.4, 147.1, -36.0))).toBe(true);
  });

  // Mutation: drop either half, and a region with only a vector archive, or
  // only maps its providers let us save, is refused.
  it("takes a vector archive or a saveable map alone, from a region or the world", () => {
    const nsw = box(150.1, -33.8, 150.5, -33.6);
    const hobart = box(147.1, -43.0, 147.5, -42.7);
    expect(savesAMap(nsw, [{ ...NSW_REGION, vector: null }])).toBe(true);
    expect(savesAMap(nsw, [{ ...NSW_REGION, basemaps: [] }])).toBe(true);
    // Another region lists NSW's maps: one no region lists counts as worldwide.
    const elsewhere = { ...SIM_UTAH, basemaps: NSW_REGION.basemaps };
    expect(
      savesAMap(nsw, [
        { ...NSW_REGION, basemaps: [], vector: null },
        elsewhere,
      ]),
    ).toBe(false);
    expect(savesAMap(hobart, [], { ...WORLD, vector: NSW_REGION.vector })).toBe(
      true,
    );
  });
});
