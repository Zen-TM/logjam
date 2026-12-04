import { describe, expect, it } from "vitest";

import {
  dismissCompassWarning,
  dismissedCompassWarnings,
  visibleCompassWarning,
} from "./compassWarnings";

const both = { enabled: true, interference: true, calibration: true };

describe("which compass warning shows", () => {
  it("shows nothing when nothing is wrong", () => {
    expect(
      visibleCompassWarning({
        ...both,
        interference: false,
        calibration: false,
        dismissed: [],
      }),
    ).toBeNull();
  });

  it("shows interference before calibration, one at a time", () => {
    expect(visibleCompassWarning({ ...both, dismissed: [] })).toBe(
      "interference",
    );
    expect(
      visibleCompassWarning({ ...both, interference: false, dismissed: [] }),
    ).toBe("calibration");
  });

  // Red when the switch stops gating: the Settings → Map row would do nothing.
  it("shows neither while the setting is off", () => {
    expect(
      visibleCompassWarning({ ...both, enabled: false, dismissed: [] }),
    ).toBeNull();
  });

  it("hides a dismissed warning and leaves the other", () => {
    expect(
      visibleCompassWarning({ ...both, dismissed: ["interference"] }),
    ).toBe("calibration");
    expect(
      visibleCompassWarning({
        ...both,
        dismissed: ["interference", "calibration"],
      }),
    ).toBeNull();
    expect(
      visibleCompassWarning({
        ...both,
        interference: false,
        dismissed: ["interference"],
      }),
    ).toBe("calibration");
  });

  it("remembers a dismissal for the session, once", () => {
    expect(dismissedCompassWarnings()).toEqual([]);
    expect(dismissCompassWarning("calibration")).toEqual(["calibration"]);
    expect(dismissCompassWarning("calibration")).toEqual(["calibration"]);
    expect(dismissedCompassWarnings()).toEqual(["calibration"]);
  });
});
