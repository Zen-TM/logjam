import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PointAnchor } from "./PointAnchor";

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

afterEach(cleanup);

describe("PointAnchor", () => {
  function mount() {
    const handlers: Record<string, (e: object) => void> = {};
    const map = {
      on: (name: string, fn: (e: object) => void) => (handlers[name] = fn),
      off: vi.fn(),
    };
    const onClose = vi.fn();
    render(
      <PointAnchor
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        map={map as any}
        point={{ latitude: -33, longitude: 150 }}
        element={document.createElement("div")}
        onClose={onClose}
      />,
    );
    return { move: handlers["movestart"]!, onClose };
  }

  // Mutation: have the movestart handler call `onClose` whatever the event
  // carries, and the panel's own nudge (`useKeepPointClear`) closes the panel
  // it was meant to uncover the point for.
  it("closes on a map move but not on the panel's own nudge", () => {
    const { move, onClose } = mount();
    move({ keepsPanel: true });
    expect(onClose).not.toHaveBeenCalled();
    move({});
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
