import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// A file becomes routes, and meets the cap, through the shared functions on
// both clients (ADR 0020); Logjam GPS's twin is `places/placeRoutes.test.ts`.
// Mutation: build the routes or count the cap here instead.
describe("routes made from a file", () => {
  it("go through the shared fileRoutes and addPlaceRoutes", () => {
    const model = readFileSync("src/components/dialogs/addWayModel.ts", "utf8");
    expect(model).toMatch(/\bfileRoutes\(/);
    expect(model).toMatch(/\baddPlaceRoutes\(/);
  });
});
