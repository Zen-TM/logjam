import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GAUGES, parseGaugeLatest } from "@logjam/shared";
import latestJson from "../../../../shared/src/__fixtures__/gauges-latest.json";
import GaugePopover from "./GaugePopover";

vi.mock("maplibre-gl", () => ({
  Marker: class {
    setLngLat() {
      return this;
    }
    addTo() {
      return this;
    }
    remove() {}
  },
}));
const viewport = vi.hoisted(() => ({ narrow: false }));
vi.mock("../../useIsMobile", () => ({ useIsMobile: () => viewport.narrow }));

const file = parseGaugeLatest(latestJson)!;
const moveHandlers: Record<string, (e: object) => void> = {};
const map = {
  on: vi.fn((name: string, fn: (e: object) => void) => {
    moveHandlers[name] = fn;
  }),
  off: vi.fn(),
  getContainer: () => document.createElement("div"),
  getCanvas: () => ({ focus: vi.fn() }),
  project: () => ({ x: 10, y: 700 }),
  panBy: vi.fn(),
};

function mount(onClose = vi.fn()) {
  render(
    <GaugePopover
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      map={map as any}
      gauge={file.gauges[0]!}
      attribution={file.attribution}
      generatedAt={file.generatedAt}
      units={file.units}
      onClose={onClose}
    />,
  );
  return screen.getByRole("dialog", { name: GAUGES.title, hidden: true });
}

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      cb: () => void;
      constructor(cb: () => void) {
        this.cb = cb;
      }
      observe() {
        this.cb();
      }
      disconnect() {}
    },
  );
  Object.assign(HTMLElement.prototype, {
    showPopover(this: HTMLElement) {
      this.removeAttribute("popover");
    },
    hidePopover() {},
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  map.panBy.mockClear();
  viewport.narrow = false;
});

describe("the gauge popover", () => {
  // Mutation: drop `docked={narrow}` from the Popover, and a phone's gauge
  // panel is anchored at the gauge again, sized by the room left around it.
  it("docks at phone width and is anchored on a desktop", () => {
    viewport.narrow = true;
    const docked = mount();
    expect(docked.className).toMatch(/docked/);
    expect(docked.style.top).toBe("");
    cleanup();
    viewport.narrow = false;
    const floating = mount();
    expect(floating.className).not.toMatch(/docked/);
    expect(floating.style.top).not.toBe("");
  });
});

describe("the docked gauge panel and the map", () => {
  // Mutation: drop `useKeepPointClear(...)` or `panelRef={panelRef}`, and a
  // gauge tapped low stays behind the panel.
  it("eases the map up when the gauge is behind the panel", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        return { top: this.tagName === "SECTION" ? 500 : 0 } as DOMRect;
      },
    );
    viewport.narrow = true;
    mount();
    expect(map.panBy).toHaveBeenCalledWith(
      [0, expect.any(Number)],
      {},
      expect.objectContaining({ keepsPanel: true }),
    );
  });

  // Mutation: have the movestart handler close whatever the event carries,
  // and the panel's own nudge closes the panel it uncovers the gauge for.
  it("closes on a map move, but not on the panel's own nudge", () => {
    const onClose = vi.fn();
    mount(onClose);
    moveHandlers["movestart"]!({ keepsPanel: true });
    expect(onClose).not.toHaveBeenCalled();
    moveHandlers["movestart"]!({});
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
