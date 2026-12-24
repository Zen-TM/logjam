import { fitSources } from "@logjam/shared";
import { describe, it, expect } from "vitest";
import {
  parseFloatStrict,
  parseIntStrict,
  parseLatLng,
  parseSources,
} from "./placeValueParsers";

describe("parseFloatStrict", () => {
  it("parses a trimmed numeric string", () => {
    expect(parseFloatStrict("  12.5 ")).toEqual({ ok: true, value: 12.5 });
  });
  it("treats empty as NaN (no value)", () => {
    const r = parseFloatStrict("   ");
    expect(r.ok).toBe(true);
    expect(Number.isNaN((r as { value: number }).value)).toBe(true);
  });
  it("fails on a non-numeric string", () => {
    expect(parseFloatStrict("abc")).toEqual({
      ok: false,
      reason: "nonNumeric",
      raw: "abc",
    });
  });
  it("accepts an in-range decimal for a ranged role (quality)", () => {
    expect(parseFloatStrict("3.5", "quality")).toEqual({
      ok: true,
      value: 3.5,
    });
  });
  it("range-checks a ranged role (quality 1-5)", () => {
    expect(parseFloatStrict("8", "quality")).toMatchObject({
      ok: false,
      reason: "scaleMismatch",
    });
    expect(parseFloatStrict("11", "quality")).toMatchObject({
      ok: false,
      reason: "outOfRange",
    });
  });
});

describe("parseIntStrict", () => {
  it("accepts an in-range integer for the role", () => {
    expect(parseIntStrict("4", "vGrade")).toEqual({ ok: true, value: 4 });
  });
  it("rejects a decimal where an integer is required", () => {
    expect(parseIntStrict("3.5", "vGrade")).toMatchObject({
      ok: false,
      reason: "decimalInInt",
    });
  });
  it("rejects booleanish words", () => {
    expect(parseIntStrict("yes", "commitment")).toMatchObject({
      ok: false,
      reason: "booleanish",
    });
    expect(parseIntStrict("no", "commitment")).toMatchObject({
      ok: false,
      reason: "booleanish",
    });
  });
  it("flags a likely scale mismatch (just above max, within 2x)", () => {
    // quality range is [1,5]; 8 ≤ 10 → scaleMismatch
    expect(parseIntStrict("8", "quality")).toMatchObject({
      ok: false,
      reason: "scaleMismatch",
    });
  });
  it("flags out-of-range beyond 2x max", () => {
    expect(parseIntStrict("11", "quality")).toMatchObject({
      ok: false,
      reason: "outOfRange",
    });
  });
  it("rejects a non-numeric string", () => {
    expect(parseIntStrict("abc", "vGrade")).toMatchObject({
      ok: false,
      reason: "nonNumeric",
    });
  });
});

describe("parseLatLng", () => {
  it("parses decimal degrees", () => {
    expect(parseLatLng("-33.5")).toEqual({ ok: true, value: -33.5 });
  });
  it("converts DMS notation, south and west negative", () => {
    const v = (raw: string) => (parseLatLng(raw) as { value: number }).value;
    expect(v("33°30'00\"S")).toBeCloseTo(-33.5);
    expect(v("33° 33' 33.12\" S")).toBeCloseTo(-33.5592);
    expect(v("150 15 0 E")).toBeCloseTo(150.25);
    expect(v("150°15'00\"W")).toBeCloseTo(-150.25);
  });
  it("refuses minutes or seconds of 60 and over", () => {
    expect(parseLatLng("33 99 99 S")).toMatchObject({ ok: false });
  });
  it("reads a decimal comma", () => {
    expect(parseLatLng("-33,5603")).toEqual({ ok: true, value: -33.5603 });
  });
  it("returns nonNumeric for unrecognised text", () => {
    expect(parseLatLng("somewhere")).toMatchObject({
      ok: false,
      reason: "nonNumeric",
    });
  });
  it("treats empty as NaN", () => {
    const r = parseLatLng("");
    expect(r.ok).toBe(true);
    expect(Number.isNaN((r as { value: number }).value)).toBe(true);
  });
});

// Mutation: return the pairs as they came from fitSources.
describe("fitSources", () => {
  const sources = (raw: string) => {
    const parsed = parseSources(raw);
    return fitSources(parsed.ok ? parsed.value : []);
  };

  it("makes a scheme-less link https and keeps plain text as a name", () => {
    expect(sources("example.org/x, see the guidebook")).toEqual({
      sources: [
        ["example", "https://example.org/x"],
        ["see the guidebook", ""],
      ],
      warnings: [],
    });
  });

  // Mutation: drop asWebLink's username check.
  it("doesn't take an email address for a link", () => {
    expect(fitSources([["Bob", "bob@example.com"]])).toEqual({
      sources: [["Bob", ""]],
      warnings: [
        'Source link "bob@example.com" isn\'t a web address — left empty',
      ],
    });
  });

  it("reads a port as part of the link, not a scheme", () => {
    expect(fitSources([["Guide", "example.org:8080/a"]]).sources).toEqual([
      ["Guide", "https://example.org:8080/a"],
    ]);
  });

  it("leaves empty what isn't a web address, and says so", () => {
    const out = sources(
      JSON.stringify([
        ["Script", "javascript:alert(1)"],
        ["Note", "page 12"],
        ["", "mailto:a@example.com"],
      ]),
    );
    expect(out.sources).toEqual([
      ["Script", ""],
      ["Note", ""],
    ]);
    expect(out.warnings).toHaveLength(3);
    expect(out.warnings[1]).toContain("page 12");
  });

  it("cuts to the API's limits, and says so", () => {
    const out = fitSources([
      ["a".repeat(201), `https://example.com/${"a".repeat(2000)}`],
      ...Array.from({ length: 50 }, (_, i): [string, string] => [`${i}`, ""]),
    ]);
    expect(out.sources).toHaveLength(50);
    expect(out.sources[0]).toEqual(["a".repeat(200), ""]);
    expect(out.warnings).toHaveLength(3);
  });
});
