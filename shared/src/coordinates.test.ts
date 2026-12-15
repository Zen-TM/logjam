import { describe, expect, it } from "vitest";
import {
  coordinateBox,
  coordinateEntry,
  coordinateNumber,
  settleCoordinates,
} from "./coordinates.js";
import { parseCoordinates } from "./mapSearch.js";
import type { LonLatBox } from "./regions.js";

const empty = { latitude: "", longitude: "" };
const both = { latitude: "-33.629", longitude: "150.3156" };
// What a form passes: nothing typed yet, so the paste is not a keystroke.
const paste = (text: string, fields = empty, view?: LonLatBox | null) =>
  coordinateEntry(text, "latitude", fields, view);
const OVER_SYDNEY: LonLatBox = {
  west: 151,
  south: -34,
  east: 151.4,
  north: -33.6,
};
const OVER_UTAH: LonLatBox = {
  west: -112.1,
  south: 40.5,
  east: -111.7,
  north: 40.9,
};

describe("coordinateEntry reads a decimal pair", () => {
  // Mutation: join the digits instead of splitting (strip everything but
  // digits and a dot), and the first case reads -33.62901503156.
  it.each([
    ["-33.6290, 150.3156", "comma and space"],
    ["-33.6290,150.3156", "comma alone"],
    ["-33.6290 150.3156", "space"],
    ["-33.6290;150.3156", "semicolon"],
    ["  -33.6290 ,  150.3156  ", "padding"],
    ["−33.6290, 150.3156", "a typographic minus"],
    ["-33.6290°, 150.3156°", "degree signs"],
    ["33.6290S 150.3156E", "letters stuck to the numbers"],
    ["S 33.6290, E 150.3156", "letters before"],
    ["33.6290s 150.3156e", "lower case letters"],
    ["150.3156E, 33.6290S", "longitude first, said by its letters"],
    ["150.3156, -33.6290", "longitude first, said by the numbers"],
  ])("fills both fields from %s (%s)", (text) => {
    expect(paste(text)).toEqual(both);
  });

  // Mutation: fill only the field the text landed in.
  it("fills both fields whichever one it landed in", () => {
    expect(coordinateEntry("-33.6290, 150.3156", "longitude", empty)).toEqual(
      both,
    );
  });

  // Mutation: accept anything with two numbers in it, and a lone number, a
  // mistake or a pair outside the globe is split into nonsense.
  it.each([
    "",
    "-33.6290",
    "-33.6290, 150.3156, 12",
    "-33.6290 abc",
    "10, 181",
    "33.6 N, 10 N",
    "-33.6 S, 150.3 E",
    "1.2.3, 4",
    "33 42' 36\"",
  ])("leaves %j as typed", (text) => {
    expect(paste(text)).toEqual({ latitude: text });
  });

  // Mutation: delete the decimal-comma guard, and "-33,15" splits into
  // latitude -33 and longitude 15; run the guard on the raw text, and the
  // typographic-minus "−33,150" splits while "-33,150" stays.
  it.each(["-33,6290", "-33,15", "12,34", "−33,150"])(
    "leaves the decimal comma %j as typed",
    (text) => {
      expect(paste(text)).toEqual({ latitude: text });
    },
  );

  // Mutation: only the guard's anchors loosen, and a comma pair with two
  // decimal commas splits.
  it("leaves two decimal commas as typed", () => {
    expect(paste("-33,6290 150,3156")).toEqual({
      latitude: "-33,6290 150,3156",
    });
  });

  // Mutation: read a minus sign as no sign, and a pair with a sign takes the
  // map's hemispheres instead of its own.
  it("takes the hemispheres a pair writes, not the map's", () => {
    expect(paste("40.7, -111.9", empty, OVER_SYDNEY)).toEqual({
      latitude: "40.7",
      longitude: "-111.9",
    });
  });

  // The search box's rule: a pair with no sign or letter takes each
  // hemisphere from where the point is.
  // Mutation: drop the view from the call, and the pair is read over the
  // first region's centre whatever the form says.
  it("takes the hemispheres of a bare pair from the view", () => {
    expect(paste("40.7 111.9", empty, OVER_UTAH)).toEqual({
      latitude: "40.7",
      longitude: "-111.9",
    });
    expect(paste("33.6290 150.3156", empty, OVER_SYDNEY)).toEqual(both);
  });

  // Mutation: prefer the view to the fields' own point.
  it("takes the hemispheres of a bare pair from the fields' own point first", () => {
    const inUtah = { latitude: "40.7", longitude: "-111.9" };
    expect(paste("40.7 111.9", inUtah, OVER_SYDNEY)).toEqual({
      latitude: "40.7",
      longitude: "-111.9",
    });
  });

  // Mutation: write `n.toFixed(6)` alone, and a pair that rounds to zero
  // keeps a "-" in the field.
  it("writes no minus sign on zero", () => {
    expect(paste("0, -0.0000001")).toEqual({
      latitude: "0",
      longitude: "0",
    });
  });

  // Mutation: String(n) in place of the six-decimal rounding, and a long pair
  // keeps every digit it was given.
  it("rounds to six decimals, as a map pick does", () => {
    expect(paste("-33.12345678, 150.1")).toEqual({
      latitude: "-33.123457",
      longitude: "150.1",
    });
  });
});

describe("coordinateEntry reads a grid reference", () => {
  const FULL = "MGA 56 245000 6264000";
  const full = parseCoordinates(FULL)!;
  const at = (n: number) => String(Number(n.toFixed(6)));

  // Mutation: read a pasted reference as a pair only, and it stays in the
  // latitude field.
  it("fills both fields from a full reference pasted into either", () => {
    const want = { latitude: at(full.lat), longitude: at(full.lon) };
    expect(paste(FULL)).toEqual(want);
    expect(coordinateEntry(FULL, "longitude", empty)).toEqual(want);
    expect(paste("56H 245000 6264000")).toEqual(want);
  });

  // Mutation: read a short reference with no reference point at all (the
  // first region's centre), and it flies to a guess.
  it("leaves a short reference as typed with no point and no view", () => {
    expect(paste("GR 441 103")).toEqual({ latitude: "GR 441 103" });
    expect(paste("MGA467143", empty, null)).toEqual({
      latitude: "MGA467143",
    });
  });

  // Mutation: ignore `view`, and a short reference never reads in a form
  // that has only the map to go on.
  it("reads a short reference against the view", () => {
    const want = parseCoordinates("GR 441 103", OVER_SYDNEY)!;
    expect(paste("GR 441 103", empty, OVER_SYDNEY)).toEqual({
      latitude: at(want.lat),
      longitude: at(want.lon),
    });
  });

  // Mutation: prefer the view to the fields' own point, and a short
  // reference lands on the map's square instead of the point's.
  it("reads a short reference against the fields' own point before the view", () => {
    const near = { latitude: "-33.8", longitude: "151.2" };
    const want = parseCoordinates("GR 441 103", OVER_SYDNEY)!;
    // The view says Utah, the point says Sydney: Sydney wins.
    expect(paste("GR 441 103", near, OVER_UTAH)).toEqual({
      latitude: at(want.lat),
      longitude: at(want.lon),
    });
  });

  // The view says Perth, the point says Sydney, and the same short reference
  // is a different place in each (a different MGA zone).
  // Mutation: read the view when the fields hold a point (swap the two in
  // `coordinateBox(fields) ?? view`).
  it("tells the fields' point from the view where they resolve differently", () => {
    const OVER_PERTH: LonLatBox = {
      west: 115.7,
      south: -32.1,
      east: 116.1,
      north: -31.8,
    };
    const fromSydney = parseCoordinates("GR 441 103", OVER_SYDNEY)!;
    const fromPerth = parseCoordinates("GR 441 103", OVER_PERTH)!;
    expect(Math.abs(fromSydney.lon - fromPerth.lon)).toBeGreaterThan(10);
    expect(
      paste(
        "GR 441 103",
        { latitude: "-33.8", longitude: "151.2" },
        OVER_PERTH,
      ),
    ).toEqual({ latitude: at(fromSydney.lat), longitude: at(fromSydney.lon) });
  });

  // A typed reference replaces the number it was typed over, so an edit form
  // hands the box of the point it opened with as the view.
  // Mutation: return null from `coordinateBox` for a valid point, and a typed
  // short reference in an edit form reads against nothing.
  it("reads a typed short reference against the point the form opened with", () => {
    const opened = coordinateBox({ latitude: "-33.8", longitude: "151.2" })!;
    const typed = { latitude: "GR 441 103", longitude: "151.2" };
    const want = parseCoordinates("GR 441 103", opened)!;
    expect(want).not.toBeNull();
    expect(settleCoordinates(typed, opened)).toEqual({
      latitude: at(want.lat),
      longitude: at(want.lon),
    });
    expect(settleCoordinates(typed)).toBeNull();
  });

  // Mutation: let out-of-range or blank text make a box.
  it("makes a box only from two numbers in range", () => {
    expect(coordinateBox({ latitude: "-33.8", longitude: "151.2" })).toEqual({
      west: 151.2,
      south: -33.8,
      east: 151.2,
      north: -33.8,
    });
    for (const fields of [
      { latitude: "", longitude: "151.2" },
      { latitude: "-33.8", longitude: "x" },
      { latitude: "-93.8", longitude: "151.2" },
      { latitude: "GR 441 103", longitude: "151.2" },
    ])
      expect(coordinateBox(fields)).toBeNull();
  });

  // Mutation: take a half-typed field for a point, and an out-of-range or
  // unreadable one becomes the reference.
  it("falls back to the view when the fields hold no point", () => {
    const want = parseCoordinates("GR 441 103", OVER_SYDNEY)!;
    for (const fields of [
      { latitude: "-33.8", longitude: "" },
      { latitude: "-33.8", longitude: "abc" },
      { latitude: "-933.8", longitude: "151.2" },
    ])
      expect(paste("GR 441 103", fields, OVER_SYDNEY)).toEqual({
        latitude: at(want.lat),
        longitude: at(want.lon),
      });
  });

  // Mutation: drop the keystroke test, and typing "MGA4671" fills both
  // fields at the fourth digit and the rest of the reference lands nowhere.
  it("never reads a keystroke, even one that completes a reference", () => {
    expect(
      coordinateEntry(
        "MGA4671",
        "latitude",
        { ...empty, latitude: "MGA467" },
        OVER_SYDNEY,
      ),
    ).toEqual({ latitude: "MGA4671" });
    expect(
      coordinateEntry("-33.6, 1", "latitude", {
        ...empty,
        latitude: "-33.6, ",
      }),
    ).toEqual({ latitude: "-33.6, 1" });
  });

  // Mutation: compare lengths alone, and a pair pasted over a selection
  // one character shorter than it is taken for a keystroke.
  it("reads a pair pasted over a selection, whatever their lengths", () => {
    expect(paste("-33, 150", { ...empty, latitude: "-33.123" })).toEqual({
      latitude: "-33",
      longitude: "150",
    });
  });

  // The blur pass: the field's own text, handed back whole, is not a
  // keystroke, so a typed reference converts on leaving.
  // Mutation: make the blur call treat its text as a keystroke (compare
  // against the text one character shorter), and nothing converts.
  it("converts a typed reference when the field is left", () => {
    const typed = { latitude: "MGA467143", longitude: "" };
    const want = parseCoordinates("MGA467143", OVER_SYDNEY)!;
    expect(
      coordinateEntry(typed.latitude, "latitude", typed, OVER_SYDNEY),
    ).toEqual({ latitude: at(want.lat), longitude: at(want.lon) });
  });

  // Mutation: let the blur pass rewrite a number, and a finished latitude
  // is reformatted under the user's cursor.
  it("leaves a plain number alone when the field is left", () => {
    const fields = { latitude: "-33.6", longitude: "150.3" };
    expect(coordinateEntry("-33.6", "latitude", fields, OVER_SYDNEY)).toEqual({
      latitude: "-33.6",
    });
  });
});

describe("coordinateNumber", () => {
  // Mutation: parseFloat, and "-33.6, 150" is quietly -33.6; Number(""), and
  // an empty field is 0.
  it("reads a plain number and nothing else", () => {
    expect(coordinateNumber(" -33.629 ")).toBe(-33.629);
    expect(coordinateNumber("0")).toBe(0);
    for (const text of ["", "  ", "-33.6, 150", "12abc", "33,6"])
      expect(coordinateNumber(text)).toBeNaN();
  });
});

describe("settleCoordinates", () => {
  const SYDNEY = { latitude: "-33.8", longitude: "151.2" };

  // Mutation: read only the latitude text, and a reference typed into the
  // longitude box and then saved is submitted as typed.
  it("reads a point typed into either field", () => {
    const want = parseCoordinates("MGA 56 245000 6264000")!;
    const point = {
      latitude: String(Number(want.lat.toFixed(6))),
      longitude: String(Number(want.lon.toFixed(6))),
    };
    expect(
      settleCoordinates({ latitude: "MGA 56 245000 6264000", longitude: "" }),
    ).toEqual(point);
    expect(
      settleCoordinates({ latitude: "", longitude: "MGA 56 245000 6264000" }),
    ).toEqual(point);
  });

  // Mutation: drop `view`, and a short reference saved from a form with empty
  // fields stays unread.
  it("reads a short reference against the fields' point, else the view", () => {
    const want = parseCoordinates("GR 441 103", OVER_SYDNEY)!;
    const point = {
      latitude: String(Number(want.lat.toFixed(6))),
      longitude: String(Number(want.lon.toFixed(6))),
    };
    expect(
      settleCoordinates({ latitude: "GR 441 103", longitude: "" }, OVER_SYDNEY),
    ).toEqual(point);
    expect(
      settleCoordinates({ latitude: "GR 441 103", longitude: "" }),
    ).toBeNull();
    expect(
      settleCoordinates({ ...SYDNEY, longitude: "GR 441 103" }, OVER_UTAH),
    ).not.toBeNull();
  });

  // Mutation: return the fields whenever nothing was read, and a blur or a
  // Save rewrites (and clears the errors of) a form that did not change.
  it("is null for numbers, blanks and mistakes", () => {
    expect(settleCoordinates(SYDNEY)).toBeNull();
    expect(settleCoordinates({ latitude: "", longitude: "" })).toBeNull();
    expect(
      settleCoordinates({ latitude: "-33,15", longitude: "x" }),
    ).toBeNull();
  });
});
