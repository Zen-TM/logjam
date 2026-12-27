import { describe, expect, it } from "vitest";
import { stripOffers } from "./stripOffers";

describe("stripOffers", () => {
  // Mutation: drop the `readOnly` check in stripOffers and a sharee is offered
  // Add again.
  it("offers a read-only strip neither Add nor delete", () => {
    expect(stripOffers({ readOnly: true })).toEqual({
      add: false,
      remove: false,
    });
  });

  it("keeps delete on a strip that adds nothing", () => {
    expect(stripOffers({})).toEqual({ add: true, remove: true });
    expect(stripOffers({ noAdd: true })).toEqual({ add: false, remove: true });
  });
});
