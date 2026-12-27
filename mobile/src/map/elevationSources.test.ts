import { describe, expect, it } from "vitest";

import { planElevationSources } from "./elevationSources";

// The saved tiles on the device are ALWAYS read and are not in this plan —
// this only decides what may leave the phone.
describe("planElevationSources", () => {
  it("uses our API for a signed-in user, with the public tiles behind it", () => {
    // API first is a privacy decision: the server fetches the DEM on its own
    // connection, so the tile indices tracing the drawn line stay off the
    // user's. The tiles remain as the fallback for an API that 404s.
    expect(planElevationSources({ isGuest: false })).toEqual({
      api: true,
      tiles: true,
    });
  });

  it("gives a guest the public tiles, since they cannot authenticate", () => {
    expect(planElevationSources({ isGuest: true })).toEqual({
      api: false,
      tiles: true,
    });
  });
});
