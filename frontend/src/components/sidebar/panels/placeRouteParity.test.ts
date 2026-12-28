import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The place page reads its ways through the shared `placeRoutes`, as
// Logjam GPS does (ADR 0020), so neither can say "No routes yet" about a place
// the other shows a route for. Mutation that turns it red: put the section back
// on its own `routes.find(... placeId ...)`.
describe("the place page's route section", () => {
  it("decides through the shared placeRoutes", () => {
    const section = readFileSync(
      "src/components/sidebar/panels/PlaceRouteSection.tsx",
      "utf8",
    );
    expect(section).toMatch(/\bplaceRoutes\(/);
    expect(section).not.toMatch(/route\.placeId === /);
  });
});
