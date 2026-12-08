import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRef } from "react";
import { liftToClearPanel, useKeepPointClear } from "./useKeepPointClear";

describe("liftToClearPanel", () => {
  // Mutation: return `pointY - panelTop` (no margin) and the first case is
  // red; return `pointY - panelTop + margin` unclamped and the visible-point
  // cases move the map when they must not.
  it("lifts a covered point to a margin above the panel's top", () => {
    const lift = liftToClearPanel(700, 500);
    expect(lift).toBeGreaterThan(200);
    // After the lift the point is above the panel, not on its edge.
    expect(700 - lift).toBeLessThan(500);
  });

  it("leaves a point that is already clear of the panel alone", () => {
    expect(liftToClearPanel(300, 500)).toBe(0);
    // Above the top, but within the dot's margin of it: still lifted.
    expect(liftToClearPanel(495, 500)).toBeGreaterThan(0);
  });
});

describe("useKeepPointClear", () => {
  const fire = () => (seen.cb as (() => void) | null)?.();
  const seen: { cb: (() => void) | null } = { cb: null };
  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: () => void) {
          seen.cb = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    seen.cb = null;
  });

  function mount(pointY: number, active = true) {
    const panel = document.createElement("section");
    panel.getBoundingClientRect = () => ({ top: 500 }) as DOMRect;
    const map = {
      getContainer: () => ({ getBoundingClientRect: () => ({ top: 0 }) }),
      project: () => ({ x: 10, y: pointY }),
      panBy: vi.fn(),
    };
    function Harness() {
      const ref = useRef<HTMLElement | null>(panel);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      useKeepPointClear(map as any, [150, -33], ref, active);
      return null;
    }
    render(<Harness />);
    return map;
  }

  // Mutation: drop `active` from the early return and a desktop panel, which
  // sits beside its point, moves the map too.
  it("pans a covered point up, as the panel's own move", () => {
    const map = mount(700);
    fire();
    expect(map.panBy).toHaveBeenCalledWith(
      [0, liftToClearPanel(700, 500)],
      {},
      { keepsPanel: true },
    );
  });

  it("does not move the map for a visible point or off a phone", () => {
    const visible = mount(300);
    fire();
    expect(visible.panBy).not.toHaveBeenCalled();
    cleanup();
    seen.cb = null;
    const desktop = mount(700, false);
    fire();
    expect(seen.cb).toBeNull();
    expect(desktop.panBy).not.toHaveBeenCalled();
  });
});
