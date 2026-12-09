import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PinSheet from "./PinSheet";
import { placeVerbEntries } from "../sidebar/panels/placeVerbMenu";
import { wayVerbEntries } from "../sidebar/panels/wayActions";

beforeEach(() => {
  // jsdom has no Popover API, and treats a closed `popover` as unrendered.
  Object.assign(HTMLElement.prototype, {
    showPopover(this: HTMLElement) {
      this.removeAttribute("popover");
    },
    hidePopover() {},
    togglePopover() {},
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount(entries: () => ReturnType<typeof placeVerbEntries>) {
  const handlers: Record<string, (e: object) => void> = {};
  const map = {
    on: (name: string, fn: (e: object) => void) => (handlers[name] = fn),
    off: vi.fn(),
    getContainer: () => document.body,
    getCanvas: () => document.body,
    project: () => ({ x: 10, y: 10 }),
    panBy: vi.fn(),
  };
  const onClose = vi.fn();
  render(
    <PinSheet
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      map={map as any}
      at={[150, -33]}
      title="Made-up Canyon"
      entries={entries}
      onClose={onClose}
    />,
  );
  return { move: handlers["movestart"]!, onClose };
}

const labels = () =>
  screen.getAllByRole("button").flatMap((b) => {
    const row = b.closest("[data-verb]");
    return row ? [b.textContent] : [];
  });

describe("PinSheet", () => {
  // Mutation: build the owner's list from `placeVerbEntries("page", …)` and
  // Open is gone; from `owned = true` always and a sharee is offered Edit.
  it("titles the panel with the place and offers an owner Open first, then Edit and Delete", () => {
    mount(() => placeVerbEntries("pin", true, () => {}));
    expect(screen.getByRole("dialog", { name: "Made-up Canyon" })).toBeTruthy();
    const verbs = labels();
    expect(verbs[0]).toBe("Open place");
    expect(verbs).toContain("Edit place");
    expect(verbs).toContain("Delete place");
    expect(verbs).not.toContain("Show on map");
  });

  it("offers a sharee a copy and no Edit, Share or Delete", () => {
    mount(() => placeVerbEntries("pin", false, () => {}));
    const verbs = labels();
    expect(verbs[0]).toBe("Open place");
    expect(verbs).toContain("Save a copy");
    for (const owner of ["Edit place", "Share…", "Delete place"])
      expect(verbs).not.toContain(owner);
  });

  // Mutation: render a way's entries without `separated` handling, or list
  // Edit for an import, and a file is offered a route's verbs.
  it("opens a way's sheet with Open first and the verbs its kind has", () => {
    const way = {
      kind: "import" as const,
      shared: false,
      placeId: null,
      viaPlace: false,
      hasOrigin: true,
      hasTrip: false,
      bounds: null,
    };
    mount(() => wayVerbEntries(way, "row", () => {}));
    const verbs = labels();
    expect(verbs[0]).toBe("Open");
    expect(verbs).not.toContain("Edit points");
    expect(verbs).toContain("Delete way");
    // A rule above the verb that ends the user's relationship with the way.
    expect(screen.getAllByRole("separator")).toHaveLength(1);
  });

  // Mutation: drop the `disabledReason` spread in PinSheet and an unavailable
  // Sharpen verb is offered as if it ran (ADR 0051).
  it("dims a verb the region cannot run and says why", () => {
    mount(() =>
      placeVerbEntries("pin", true, () => {}, false, {
        makeTopo: { state: "Not available here", reason: "Made-up reason." },
      }),
    );
    const row = document.querySelector('[data-verb="makeTopo"]')!;
    expect(row.textContent).toContain("Not available here");
    expect(row.querySelector("button")!.getAttribute("aria-disabled")).toBe(
      "true",
    );
  });

  // Mutation: close on every movestart, and the panel's own nudge closes it.
  it("runs a verb after closing, and closes when the map moves away", () => {
    const run = vi.fn();
    const { move, onClose } = mount(() => placeVerbEntries("pin", true, run));
    move({ keepsPanel: true });
    expect(onClose).not.toHaveBeenCalled();
    move({});
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText("Edit place"));
    expect(run).toHaveBeenCalledWith("edit");
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
