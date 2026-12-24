import { beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (event: unknown, gesture: unknown) => unknown;
const rn = vi.hoisted(() => ({
  config: {} as Record<string, Handler>,
}));
vi.mock("react-native", () => ({
  PanResponder: {
    create: (config: Record<string, Handler>) => {
      rn.config = config;
      return { panHandlers: {} };
    },
  },
  Animated: {
    Value: class {
      setValue() {}
    },
    ValueXY: class {
      addListener() {}
      setValue() {}
      stopAnimation() {}
    },
    decay: () => ({ start: () => {} }),
  },
}));
const { createPdfGestures } = await import("./pdfGestures");
const { layoutPages } = await import("./pdfLayout");

const stage = { width: 400, height: 800, top: 100 };
const boxes = layoutPages(
  Array.from({ length: 4 }, () => ({ widthPt: 200, heightPt: 300 })),
  stage.width,
);
let view = { x: 0, y: 0, scale: 1 };
const touch = (...points: [number, number][]) => ({
  nativeEvent: { touches: points.map(([pageX, pageY]) => ({ pageX, pageY })) },
});
const still = { dx: 0, dy: 0, vx: 0, vy: 0 };
const tap = (pageX: number, pageY: number, timestamp: number) => {
  rn.config.onPanResponderGrant(touch([pageX, pageY]), still);
  rn.config.onPanResponderRelease(
    { nativeEvent: { touches: [], pageX, pageY, timestamp } },
    still,
  );
};

beforeEach(() => {
  const gestures = createPdfGestures();
  gestures.listen(
    (next) => {
      view = next;
    },
    () => {},
  );
  gestures.setBounds(stage, boxes);
});

describe("a PDF under the fingers", () => {
  // Mutation: allow the termination request, React Native's default. Its Modal
  // then takes the gesture as the second finger lands (seen on a Galaxy S9).
  it("keeps the gesture when a second finger lands", () => {
    expect(rn.config.onPanResponderTerminationRequest({}, still)).toBe(false);
  });

  // Mutation: measure a pinch from where the first finger went down, and the
  // page jumps as the second lands.
  it("zooms by a pinch, from where the second finger landed", () => {
    rn.config.onPanResponderGrant(touch([200, 400]), still);
    rn.config.onPanResponderMove(touch([200, 400], [200, 600]), still);
    expect(view).toEqual({ x: 0, y: 0, scale: 1 });
    rn.config.onPanResponderMove(touch([200, 300], [200, 700]), still);
    // The point between the fingers, 400 down the stage, stays put.
    expect(view).toEqual({ x: -200, y: -400, scale: 2 });
  });

  // Mutation: drop the DOUBLE_TAP_MS check, and two slow taps zoom.
  it("zooms in and back out on a double tap, not on two slow ones", () => {
    tap(200, 500, 1000);
    tap(200, 500, 2000);
    expect(view.scale).toBe(1);
    tap(200, 500, 2150);
    expect(view.scale).toBe(3);
    tap(200, 500, 4000);
    tap(200, 500, 4150);
    expect(view.scale).toBe(1);
  });
});
