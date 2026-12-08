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
const map = {
  on: vi.fn(),
  off: vi.fn(),
  getContainer: () => document.createElement("div"),
  getCanvas: () => ({ focus: vi.fn() }),
};

function mount() {
  render(
    <GaugePopover
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      map={map as any}
      gauge={file.gauges[0]!}
      attribution={file.attribution}
      generatedAt={file.generatedAt}
      units={file.units}
      onClose={vi.fn()}
    />,
  );
  return screen.getByRole("dialog", { name: GAUGES.title, hidden: true });
}

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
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
