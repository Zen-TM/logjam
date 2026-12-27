import { describe, expect, it } from "vitest";
import {
  packRejectedFixes,
  parseRejectedFixes,
  REJECTED_FIXES_PER_BATCH,
  type RejectedFix,
} from "./rejectedFixes.js";

const fix: RejectedFix = {
  reason: "inaccurate",
  segment: 0,
  lon: 150.123456789012,
  lat: -33.123456789012,
  altitudeM: 812.3000030517578,
  accuracyM: 48.20000076293945,
  timestampMs: 1_780_000_000_123,
  speedMps: 0.4300000071525574,
  headingDeg: 271.2000122070312,
  altitudeAccuracyM: null,
};
const packed = {
  reason: ["inaccurate"],
  segment: [0],
  lon: [150.1234568],
  lat: [-33.1234568],
  timestampMs: [1_780_000_000_123],
  altitudeM: [812.3],
  accuracyM: [48.2],
  speedMps: [0.43],
  headingDeg: [271],
  altitudeAccuracyM: [null],
};

describe("packRejectedFixes", () => {
  // Mutation: change a field's decimal places, or round null to 0.
  it("packs each field into a column, rounded", () => {
    expect(packRejectedFixes([fix])).toEqual(packed);
  });

  // Mutation: send an object per fix, or stop rounding. 160 KB is what the
  // constant's comment promises a phone's upload is.
  it("keeps a full batch small", () => {
    const fixes = Array.from({ length: REJECTED_FIXES_PER_BATCH }, () => fix);
    expect(JSON.stringify(packRejectedFixes(fixes)).length).toBeLessThan(
      160 * 1024,
    );
  });
});

describe("parseRejectedFixes", () => {
  // Mutation: return the value itself, and an undeclared field is stored.
  it("keeps the declared fields only", () => {
    expect(parseRejectedFixes({ ...packed, note: ["x"] })).toEqual(packed);
  });

  // Mutation: drop a check, or put the value in the message.
  it.each([
    ["nothing", undefined],
    ["no fixes", { ...packed, reason: [] }],
    ["an unknown reason", { ...packed, reason: ["Secret Slot"] }],
    ["a missing field", { ...packed, lat: undefined }],
    ["a column of another length", { ...packed, lon: [150, 151] }],
    ["a missing coordinate", { ...packed, lat: [null] }],
    ["text in a number", { ...packed, accuracyM: ["Secret Slot"] }],
  ])("refuses %s without repeating it", (_name, value) => {
    expect(() => parseRejectedFixes(value)).toThrow(/^fixes/);
    expect(() => parseRejectedFixes(value)).not.toThrow(/Secret/);
  });
});
