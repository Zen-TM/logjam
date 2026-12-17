import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ToastProvider, useToast } from "./ToastProvider";

// jsdom has no Popover API, so the calls are recorded on the prototype.
const calls: string[] = [];
HTMLElement.prototype.showPopover = () => void calls.push("show");
HTMLElement.prototype.hidePopover = () => void calls.push("hide");

afterEach(() => {
  cleanup();
  calls.length = 0;
});

describe("the toast stack joins the top layer", () => {
  // Mutation: drop `popover="manual"` / the showPopover() call, and a toast
  // raised while a modal Dialog is open paints under it, where no z-index helps.
  // Re-showing after each change is what lifts it above a Dialog opened later.
  it("is a manual popover, shown again for each toast and hidden when empty", () => {
    const grabbed: { toast?: ReturnType<typeof useToast> } = {};
    const Grab = () => {
      const api = useToast();
      useEffect(() => {
        grabbed.toast = api;
      });
      return null;
    };
    vi.useFakeTimers();
    const { container } = render(
      <ToastProvider>
        <Grab />
      </ToastProvider>,
    );
    expect(container.querySelector("[popover=manual]")).not.toBeNull();
    calls.length = 0;
    act(() => grabbed.toast?.error("Could not share."));
    expect(screen.getByText("Could not share.")).toBeTruthy();
    expect(calls).toEqual(["hide", "show"]);
    calls.length = 0;
    act(() => grabbed.toast?.done("Saved."));
    expect(calls).toEqual(["hide", "show"]);
    calls.length = 0;
    act(() => void vi.advanceTimersByTime(60_000));
    expect(calls[calls.length - 1]).toBe("hide");
    vi.useRealTimers();
  });
});

function Buttons() {
  const toast = useToast();
  return (
    <>
      <button
        type="button"
        onClick={() => {
          toast.error("Couldn't load your account.");
          toast.error("Couldn't load your account.");
          toast.error("Couldn't load your account.");
        }}
      >
        same
      </button>
      <button
        type="button"
        onClick={() => toast.error("Couldn't load places.")}
      >
        other
      </button>
    </>
  );
}

describe("toasts", () => {
  // Mutation: remove the same-message check in `push`, and three failed loads
  // stack three identical toasts.
  it("shows one toast for the same message said again while it is up", () => {
    render(
      <ToastProvider>
        <Buttons />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByText("same"));
    expect(screen.getAllByText("Couldn't load your account.")).toHaveLength(1);
    fireEvent.click(screen.getByText("other"));
    expect(
      // The stack is a closed popover in jsdom, which has no Popover API.
      screen.getAllByRole("button", { name: /dismiss/i, hidden: true }),
    ).toHaveLength(2);
  });
});

describe("a busy toast", () => {
  // Mutation: let a busy toast time out like a done one, and a long import
  // shows nothing after the first few seconds.
  it("stays until the function it returned is called", () => {
    const grabbed: { toast?: ReturnType<typeof useToast> } = {};
    const Grab = () => {
      const api = useToast();
      useEffect(() => {
        grabbed.toast = api;
      });
      return null;
    };
    vi.useFakeTimers();
    render(
      <ToastProvider>
        <Grab />
      </ToastProvider>,
    );
    let stop = () => {};
    act(() => {
      stop = grabbed.toast!.busy("Importing…");
    });
    act(() => void vi.advanceTimersByTime(10 * 60_000));
    expect(screen.getByText("Importing…")).toBeTruthy();
    act(() => stop());
    expect(screen.queryByText("Importing…")).toBeNull();
    vi.useRealTimers();
  });
});
