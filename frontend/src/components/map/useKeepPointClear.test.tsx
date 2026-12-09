import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRef } from "react";
import { liftToClearPanel } from "@logjam/shared";
import { useKeepPointClear } from "./useKeepPointClear";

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

  // Mutation: drop the `panBy` call, or the `KEEPS_PANEL` data from it, and
  // the first assertion goes red.
  it("pans a covered point up, as the panel's own move", () => {
    const map = mount(700);
    fire();
    expect(map.panBy).toHaveBeenCalledWith(
      [0, liftToClearPanel(700, 500)],
      {},
      { keepsPanel: true },
    );
  });

  // Mutation: drop `active` from the early return and a desktop panel, which
  // sits beside its point, moves the map too.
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
