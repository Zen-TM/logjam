import { afterEach, describe, expect, it } from "vitest";
import { setDisplayUnits } from "@logjam/shared";
import { gpsSignalMessage } from "./gpsSignalMessage";

describe("gpsSignalMessage", () => {
  afterEach(() => setDisplayUnits("metric"));

  // Mutation: return the metres sentence whatever the units.
  it("says the weak fix's error in metres, or in yards for imperial units", () => {
    expect(gpsSignalMessage(true)).toBe(
      "Weak GPS signal — your position could be out by hundreds of metres.",
    );
    setDisplayUnits("imperial");
    expect(gpsSignalMessage(true)).toBe(
      "Weak GPS signal — your position could be out by hundreds of yards.",
    );
  });

  // Mutation: return the weak-signal sentence for a lost one.
  it("says the same whatever the units when the signal is gone", () => {
    const lost = "No GPS signal — the grey arrow is where you last had one.";
    expect(gpsSignalMessage(false)).toBe(lost);
    setDisplayUnits("imperial");
    expect(gpsSignalMessage(false)).toBe(lost);
  });
});
