import { describe, expect, it, vi } from "vitest";
import { liftToClearPanel } from "@logjam/shared";
import {
  centreToClearSheet,
  panIfHidden,
  PIN_EASE_MS,
  useKeepPointClear,
  type MapBox,
  type PointProjector,
} from "./keepPointClear";

// Enough of React to run a hook by hand (mobile's vitest has no renderer):
// each `render` is one pass, and an effect reruns when its deps change.
const hooks = vi.hoisted(() => ({
  slots: [] as unknown[],
  at: 0,
  pending: [] as (() => void)[],
}));
vi.mock("react", () => {
  const slot = <T>(init: () => T): [T, number] => {
    const at = hooks.at++;
    if (!(at in hooks.slots)) hooks.slots[at] = init();
    return [hooks.slots[at] as T, at];
  };
  return {
    useRef: (current: unknown) => slot(() => ({ current }))[0],
    useState: (init: unknown) => {
      const [value, at] = slot(() => init);
      return [value, (next: unknown) => (hooks.slots[at] = next)];
    },
    useCallback: (fn: unknown) => fn,
    useEffect: (fn: () => (() => void) | void, deps?: unknown[]) => {
      const [effect] = slot(
        () => ({}) as { deps?: unknown[]; off?: (() => void) | void },
      );
      if (deps && effect.deps?.every((d, i) => Object.is(d, deps[i]))) return;
      effect.deps = deps;
      hooks.pending.push(() => {
        effect.off?.();
        effect.off = fn();
      });
    },
  };
});

// A 400 x 800 dp map whose top is the screen's top; the view's middle is
// (200, 400). `project` puts the point at a fixed y, and `unproject` names the
// view position it was asked about so the test can read what was asked.
const size = { width: 400, height: 800 };
const mapAt = (pointY: number): PointProjector => ({
  project: async () => [123, pointY],
  unproject: async ([x, y]) => [x, y],
});

describe("centreToClearSheet", () => {
  // Mutation: return the centre of the view without the lift (or ignore the
  // sheet's top) and the first case is red; drop the `lift <= 0` return and
  // the second and third cases pan a visible point.
  it("asks for the centre as far below the middle as the shared rule lifts", async () => {
    const lift = liftToClearPanel(700, 500);
    expect(lift).toBeGreaterThan(0);
    expect(await centreToClearSheet(mapAt(700), [1, 2], 500, 0, size)).toEqual([
      200,
      400 + lift,
    ]);
  });

  it("leaves a point above the sheet alone", async () => {
    expect(
      await centreToClearSheet(mapAt(300), [1, 2], 500, 0, size),
    ).toBeNull();
  });

  it("leaves a point alone when the sheet fills the map", async () => {
    expect(await centreToClearSheet(mapAt(5), [1, 2], 0, 0, size)).toBeNull();
  });

  // Mutation: compare the view's own y to the screen's sheet top (skip
  // `mapTop`) and this case moves a point that is in view.
  it("reads the sheet's top in screen pixels, below a map that starts lower", async () => {
    // The map starts 100 dp down: its y 300 is screen y 400, above a sheet at 500.
    expect(
      await centreToClearSheet(mapAt(300), [1, 2], 500, 100, size),
    ).toBeNull();
    // y 500 is screen y 600, behind it.
    expect(
      await centreToClearSheet(mapAt(500), [1, 2], 500, 100, size),
    ).not.toBeNull();
  });
});

describe("panIfHidden", () => {
  const box: MapBox = { top: 0, ...size };
  const run = (
    over: Partial<Parameters<typeof panIfHidden>[0]> & { pointY?: number } = {},
  ) => {
    const pan = vi.fn();
    const { pointY = 700, ...rest } = over;
    return panIfHidden({
      enabled: true,
      lngLat: [1, 2],
      sheetTop: 500,
      map: mapAt(pointY),
      measure: async () => box,
      pan,
      isCurrent: () => true,
      ...rest,
    }).then(() => pan);
  };

  // Mutation: drop the `pan(centre)` call and this goes red.
  it("pans a hidden point to the centre that clears the sheet", async () => {
    const pan = await run();
    expect(pan).toHaveBeenCalledWith([200, 400 + liftToClearPanel(700, 500)]);
  });

  // Mutation: pan whatever `centreToClearSheet` returned, null included (or
  // skip its `lift <= 0` return) and this goes red.
  it("does not pan a point already above the sheet", async () => {
    expect(await run({ pointY: 300 })).not.toHaveBeenCalled();
  });

  // Mutation: drop the `isCurrent()` check and this goes red.
  it("does not pan once the sheet has moved on before the map answered", async () => {
    let current = true;
    const pan = vi.fn();
    const map: PointProjector = {
      project: async () => {
        current = false;
        return [123, 700];
      },
      unproject: async ([x, y]) => [x, y],
    };
    await panIfHidden({
      enabled: true,
      lngLat: [1, 2],
      sheetTop: 500,
      map,
      measure: async () => box,
      pan,
      isCurrent: () => current,
    });
    expect(pan).not.toHaveBeenCalled();
  });

  // Mutation: drop `enabled` (follow mode, map not loaded), the null point,
  // the null sheet top or the missing map from the gate and its case is red.
  it("asks nothing of the map until everything is known", async () => {
    for (const off of [
      { enabled: false },
      { lngLat: null },
      { sheetTop: null },
      { map: null },
    ]) {
      expect(await run(off)).not.toHaveBeenCalled();
    }
  });

  // Mutation: drop the try/catch and a map that rejects rejects the pass.
  it("leaves the point alone when the map cannot answer", async () => {
    const map: PointProjector = {
      project: async () => {
        throw new Error("no map yet");
      },
      unproject: async () => [0, 0],
    };
    const pan = await run({ map });
    expect(pan).not.toHaveBeenCalled();
  });

  // Mutation: skip the `!box` return and an unmeasured view reads `.top` of null.
  it("does nothing when the view cannot be measured", async () => {
    expect(await run({ measure: async () => null })).not.toHaveBeenCalled();
  });

  // Mutation: skip `centreBetween` when `upper` is given, or centre on the
  // whole map instead of the gap, and this goes red.
  it("centres a place's point between the top controls and the sheet", async () => {
    const pan = await run({ upper: 100, pointY: 250 });
    // In view already, at y 250; the gap's middle is y 300, so the camera
    // centre goes 50 up from the view's middle. x goes to the point's own.
    expect(pan).toHaveBeenCalledWith([123, 350]);
  });
});

describe("useKeepPointClear over a place's pin", () => {
  // Mutation: mark the point centred as soon as it is panned to, and the height
  // inside the ease only lifts it; never mark it, and a later sheet height
  // moves a map whose point is already in view.
  it("centres once, again for a height inside the ease, then only if hidden", async () => {
    vi.useFakeTimers();
    hooks.slots = [];
    const pan = vi.fn();
    const mapRef = { current: mapAt(250) };
    const viewRef = {
      current: {
        measureInWindow: (
          done: (x: number, y: number, w: number, h: number) => void,
        ) => done(0, 0, size.width, size.height),
      } as never,
    };
    let top: (value: number) => void = () => {};
    const render = async () => {
      hooks.at = 0;
      // eslint-disable-next-line react-hooks/rules-of-hooks -- React is stubbed above
      top = useKeepPointClear(mapRef, viewRef, [1, 2], true, pan, 100);
      for (const run of hooks.pending.splice(0)) run();
      await vi.advanceTimersByTimeAsync(0);
    };
    const sheetAt = async (value: number) => {
      top(value);
      await render();
    };
    await render();

    await sheetAt(500);
    expect(pan).toHaveBeenLastCalledWith([123, 350]);
    await vi.advanceTimersByTimeAsync(PIN_EASE_MS / 2);
    await sheetAt(400);
    expect(pan).toHaveBeenCalledTimes(2);
    expect(pan).toHaveBeenLastCalledWith([123, 400]);

    await vi.advanceTimersByTimeAsync(PIN_EASE_MS);
    await sheetAt(450);
    expect(pan).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });
});
