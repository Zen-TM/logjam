import { describe, expect, it } from "vitest";
import { swipeDeletes } from "./swipeDelete";

describe("swipeDeletes", () => {
  // Mutation: lower COMMIT_FRACTION to 0.1, and a scroll that drifts sideways
  // deletes a notification.
  it("needs a real drag, either way", () => {
    expect(swipeDeletes(100, 0, 360)).toBe(false);
    expect(swipeDeletes(150, 0, 360)).toBe(true);
    expect(swipeDeletes(-150, 0, 360)).toBe(true);
  });

  // Mutation: drop the sign check, and a flick back toward the start deletes.
  it("lets a flick in the drag's direction go a shorter way", () => {
    expect(swipeDeletes(80, 1.2, 360)).toBe(true);
    expect(swipeDeletes(80, -1.2, 360)).toBe(false);
    expect(swipeDeletes(20, 1.2, 360)).toBe(false);
  });

  // Mutation: drop the width guard, and a row not yet laid out deletes on a touch.
  it("never deletes a row with no width yet", () => {
    expect(swipeDeletes(10, 2, 0)).toBe(false);
  });
});
