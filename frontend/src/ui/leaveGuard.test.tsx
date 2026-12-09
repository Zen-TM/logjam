import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useLeaveGuard } from "./leaveGuard";

afterEach(cleanup);

function Form({ dirty }: { dirty: boolean }) {
  useLeaveGuard(dirty);
  return null;
}

// What the browser does at reload: ask if anything cancelled the event.
const asks = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

describe("useLeaveGuard", () => {
  // Mutation: make the cleanup remove the listener without the `holding` count.
  it("asks while any form is dirty, and stops with the last one", () => {
    expect(asks()).toBe(false);
    const a = render(<Form dirty />);
    const b = render(<Form dirty />);
    expect(asks()).toBe(true);
    a.unmount();
    expect(asks()).toBe(true);
    b.rerender(<Form dirty={false} />);
    expect(asks()).toBe(false);
  });
});
