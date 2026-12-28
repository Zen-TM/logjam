import { describe, expect, it } from "vitest";
import { placeRoutes } from "./placeRoute.js";

const drawn = (id: string, placeId: string | null) => ({ id, placeId });
const file = (id: string, mediaType: string) => ({ id, mediaType });

describe("placeRoutes", () => {
  // Mutation: return the first match only, or let a drawn route hide the file.
  it("is every drawn route on the place, and its track file", () => {
    const [a, b] = [drawn("r1", "p1"), drawn("r3", "p1")];
    const gpx = file("m2", "application/gpx+xml");
    expect(
      placeRoutes(
        "p1",
        [a, drawn("r2", "p2"), b],
        [file("m1", "image/jpeg"), gpx],
      ),
    ).toEqual({ routes: [a, b], file: gpx });
  });

  it("is empty with neither", () => {
    expect(
      placeRoutes("p1", [drawn("r1", null)], [file("m1", "image/png")]),
    ).toEqual({ routes: [], file: null });
  });
});
