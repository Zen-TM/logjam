import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import NavRail from "./NavRail";

const narrow = vi.hoisted(() => ({ on: false }));
vi.mock("../../useIsMobile", () => ({ useIsMobile: () => narrow.on }));

afterEach(() => {
  cleanup();
  narrow.on = false;
});

// Mutation that turns this red: drop the focus call from NavRail's toggle (the
// panel opens and focus stays on the rail, 9 Tabs from the panel's controls).
describe("opening a page from the rail with the keyboard", () => {
  it("moves focus into the panel", async () => {
    const open = vi.fn();
    render(
      <>
        <NavRail activePanel={null} onPanelChange={open} badgeCounts={{}} />
        <aside id="panel" tabIndex={-1} />
      </>,
    );
    // fireEvent.click leaves detail at 0, as Enter and Space do.
    fireEvent.click(screen.getByRole("button", { name: /^Places/ }));
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(document.getElementById("panel")),
    );
    expect(open).toHaveBeenCalledWith("places");
  });

  it("leaves a pointer click where it is", async () => {
    render(
      <>
        <NavRail activePanel={null} onPanelChange={() => {}} badgeCounts={{}} />
        <aside id="panel" tabIndex={-1} />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: /^Places/ }), {
      detail: 1,
    });
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(document.activeElement).toBe(document.body);
  });
});

describe("the narrow tab bar", () => {
  // Mutation: drop the Map button from NavRail, or its onClick.
  it("starts with Map, which closes the open page", () => {
    narrow.on = true;
    const change = vi.fn();
    render(
      <NavRail
        activePanel="places"
        onPanelChange={change}
        badgeCounts={{ inbox: 10, plans: 1 }}
      />,
    );
    const nav = screen.getByRole("navigation", { name: "Pages" });
    const tabs = within(nav).getAllByRole("button");
    expect(tabs.map((tab) => tab.textContent?.trim())).toEqual([
      "Map",
      "Places",
      "Trips",
      "Ways",
      "More 10",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Map" }));
    expect(change).toHaveBeenCalledWith(null);
    // More counts unread Inbox rows only: an invite is one of them, so adding
    // Plans' count would count it twice. Mutation: sum `plans` into it.
    expect(
      screen.getByRole("button", { name: "More, 10 unread" }),
    ).toBeTruthy();
  });

  // Mutation: drop the `!onMap` guard: Map unmounts an armed route tool
  // without its discard confirm.
  it.each(["way-draw", "measure"] as const)(
    "leaves a drawing tool alone when Map is pressed during %s",
    (panel) => {
      narrow.on = true;
      const change = vi.fn();
      render(
        <NavRail activePanel={panel} onPanelChange={change} badgeCounts={{}} />,
      );
      const map = screen.getByRole("button", { name: "Map" });
      expect(map.getAttribute("aria-current")).toBe("page");
      fireEvent.click(map);
      expect(change).not.toHaveBeenCalled();
    },
  );

  // Mutation: put the toggle back on narrow: pressing the lit tab then closes
  // the page to the Map instead of returning to its root.
  it("returns a lit tab to its root instead of closing the page", () => {
    narrow.on = true;
    const change = vi.fn();
    render(
      <NavRail
        activePanel="place-detail"
        onPanelChange={change}
        badgeCounts={{}}
      />,
    );
    // A place's page lights Places, not Map.
    expect(
      screen
        .getByRole("button", { name: "Places" })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(
      screen.getByRole("button", { name: "Map" }).getAttribute("aria-current"),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Places" }));
    expect(change).toHaveBeenCalledWith("places");
  });

  // Mutation: put the Menu back on More: it then opens a popover, not the page.
  it("opens More as a page", () => {
    narrow.on = true;
    const change = vi.fn();
    render(
      <NavRail activePanel={null} onPanelChange={change} badgeCounts={{}} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(change).toHaveBeenCalledWith("more");
  });

  it("lights More for a page that lives in it", () => {
    narrow.on = true;
    render(
      <NavRail
        activePanel="plan-detail"
        onPanelChange={() => {}}
        badgeCounts={{}}
      />,
    );
    expect(
      screen.getByRole("button", { name: "More" }).getAttribute("data-active"),
    ).toBe("true");
  });
});

describe("the desktop rail", () => {
  // Mutation: make the toggle always open, so the rail's pressed icon stays.
  it("closes the open page when its icon is pressed again", () => {
    const change = vi.fn();
    render(
      <NavRail activePanel="places" onPanelChange={change} badgeCounts={{}} />,
    );
    fireEvent.click(screen.getByRole("button", { name: /^Places/ }));
    expect(change).toHaveBeenCalledWith(null);
  });
});
