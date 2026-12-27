import { describe, expect, it } from "vitest";

import { sheetAfterLeaving } from "./settingsSheet";

// Mutation: send placeTypeForm to "closed" (system Back then closed the whole sheet).
describe("sheetAfterLeaving", () => {
  it("takes a form back to its list and closes a list", () => {
    expect(sheetAfterLeaving({ kind: "placeTypeForm", editing: null })).toEqual(
      { kind: "placeTypes" },
    );
    expect(
      sheetAfterLeaving({
        kind: "fieldForm",
        entity: "tripLog",
        editing: null,
      }),
    ).toEqual({ kind: "fields", entity: "tripLog" });
    expect(sheetAfterLeaving({ kind: "placeTypes" })).toEqual({
      kind: "closed",
    });
    expect(sheetAfterLeaving({ kind: "fields", entity: "place" })).toEqual({
      kind: "closed",
    });
  });
});
