import { describe, expect, it } from "vitest";
import {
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
  timestampMs: 1_780_000_000_000,
  speedMps: 0.4300000071525574,
  headingDeg: 271.2000122070312,
  altitudeAccuracyM: 12.34000015258789,
};

describe("parseRejectedFixes", () => {
  // Mutation: return the entry itself, and an undeclared field is stored.
  it("keeps the declared fields only", () => {
    expect(parseRejectedFixes([{ ...fix, note: "x" }])).toEqual([fix]);
  });

  it("reads an unmeasured channel as null", () => {
    const { speedMps: _speed, ...rest } = fix;
    expect(parseRejectedFixes([rest])).toEqual([{ ...fix, speedMps: null }]);
  });

  // Mutation: drop a check, or put the value in the message.
  it.each([
    ["not an array", { fixes: 1 }],
    ["an empty array", []],
    ["a null entry", [null]],
    ["an unknown reason", [{ ...fix, reason: "Secret Slot" }]],
    ["an inherited reason", [{ ...fix, reason: "toString" }]],
    ["a missing coordinate", [{ ...fix, lat: undefined }]],
    ["text in a number", [{ ...fix, accuracyM: "Secret Slot" }]],
  ])("refuses %s without repeating it", (_name, value) => {
    expect(() => parseRejectedFixes(value)).toThrow(/^fixes/);
    expect(() => parseRejectedFixes(value)).not.toThrow(/Secret/);
  });

  // Mutation: raise REJECTED_FIXES_PER_BATCH to 10,000. The API reads 1 MB
  // of body (`express.json` in api/src/index.ts).
  it("keeps a full batch well inside the body limit", () => {
    const fixes = Array.from({ length: REJECTED_FIXES_PER_BATCH }, () => fix);
    expect(JSON.stringify({ fixes }).length).toBeLessThan(700 * 1024);
  });
});
