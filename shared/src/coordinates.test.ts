import { describe, expect, it } from "vitest";
import { positionText, readPosition } from "./coordinates.js";
import { PLACE_FORM, positionMessage } from "./contracts/placeForm.js";
import { parseCoordinates } from "./mapSearch.js";
import type { LonLatBox } from "./regions.js";

const OVER_SYDNEY: LonLatBox = {
  west: 151,
  south: -34,
  east: 151.4,
  north: -33.6,
};
const OVER_PERTH: LonLatBox = {
  west: 115.7,
  south: -32.1,
  east: 116.1,
  north: -31.8,
};
const OVER_UTAH: LonLatBox = {
  west: -112.1,
  south: 40.5,
  east: -111.7,
  north: 40.9,
};
const is = (latitude: number, longitude: number) =>
  expect.objectContaining({ latitude, longitude });

describe("readPosition reads what the search box reads", () => {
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
  ])("reads %s (%s)", (text) => {
    expect(readPosition(text, null)).toEqual(is(-33.629, 150.3156));
  });

  // Mutation: read a pasted reference as a pair only, and it is unreadable.
  it("reads a full grid reference and degrees-minutes-seconds", () => {
    const full = parseCoordinates("MGA 56 245000 6264000")!;
    expect(readPosition("MGA 56 245000 6264000", null)).toEqual(
      is(Number(full.lat.toFixed(6)), Number(full.lon.toFixed(6))),
    );
    expect(readPosition("56H 245000 6264000", null)).toEqual(
      is(Number(full.lat.toFixed(6)), Number(full.lon.toFixed(6))),
    );
    expect(readPosition(`33°37'44"S 150°18'56"E`, null)).toEqual(
      is(-33.628889, 150.315556),
    );
  });

  // Mutation: read a pair with a minus sign over the map's hemispheres, and
  // a Utah pair typed with its own signs flips over Sydney.
  it("takes the hemispheres a pair writes, not the reference's", () => {
    expect(readPosition("40.7, -111.9", OVER_SYDNEY)).toEqual(is(40.7, -111.9));
  });

  // Mutation: drop the reference from the call, and a bare pair is read over
  // the first region's centre whatever the form says.
  it("takes the hemispheres of a bare pair from the reference", () => {
    expect(readPosition("40.7 111.9", OVER_UTAH)).toEqual(is(40.7, -111.9));
    expect(readPosition("33.6290 150.3156", OVER_SYDNEY)).toEqual(
      is(-33.629, 150.3156),
    );
  });
});

describe("readPosition reads a short grid reference against the reference", () => {
  // Mutation: read a short reference with no reference at all (the first
  // region's centre), and it flies to a guess.
  it("is unreadable without one", () => {
    expect(readPosition("GR 441 103", null)).toEqual({ error: "unreadable" });
    expect(readPosition("GR441103", null)).toEqual({ error: "unreadable" });
  });

  // Mutation: ignore the reference, or read it against the wrong zone: the
  // same figures are a different place in Sydney's zone and Perth's.
  it("reads it where the reference is", () => {
    const sydney = parseCoordinates("GR 441 103", OVER_SYDNEY)!;
    const perth = parseCoordinates("GR 441 103", OVER_PERTH)!;
    expect(Math.abs(sydney.lon - perth.lon)).toBeGreaterThan(10);
    expect(readPosition("GR 441 103", OVER_SYDNEY)).toEqual(
      is(Number(sydney.lat.toFixed(6)), Number(sydney.lon.toFixed(6))),
    );
    expect(readPosition("GR 441 103", OVER_PERTH)).toEqual(
      expect.objectContaining({ longitude: expect.closeTo(116.4, 1) }),
    );
  });
});

describe("readPosition refuses what is not a position", () => {
  // Mutation: delete the decimal-comma guard, and "-33,15" splits into
  // latitude -33 and longitude 15; run the guard on the raw text, and the
  // typographic-minus "−33,150" splits while "-33,150" stays.
  it.each(["-33,6290", "-33,15", "12,34", "−33,150"])(
    "does not split the decimal comma %j",
    (text) => {
      expect(readPosition(text, OVER_SYDNEY)).toEqual({
        error: "unreadable",
      });
    },
  );

  // Mutation: loosen the guard's anchors, and a comma pair with two decimal
  // commas splits.
  it("does not split two decimal commas", () => {
    expect(readPosition("-33,6290 150,3156", null)).toEqual({
      error: "unreadable",
    });
  });

  // Mutation: return "unreadable" for blank text, and a required field says
  // it cannot read nothing instead of asking for it.
  it.each(["", "   "])("says %j is empty", (text) => {
    expect(readPosition(text, null)).toEqual({ error: "empty" });
  });

  // Mutation: fold "lonely" into "unreadable", and a latitude typed first is
  // told it is not a position.
  it.each(["-33.6290", "150", "-33.6290,", "  12.5 ; "])(
    "says %j is one number with no partner",
    (text) => {
      expect(readPosition(text, OVER_SYDNEY)).toEqual({ error: "lonely" });
    },
  );

  // Mutation: accept anything with two numbers in it, and a pair outside the
  // globe or a mistake is split into nonsense.
  it.each([
    "-33.6290, 150.3156, 12",
    "-33.6290 abc",
    "10, 181",
    "95, 200",
    "33.6 N, 10 N",
    "-33.6 S, 150.3 E",
    "1.2.3, 4",
    "hello",
    "+33.6, 150.3",
    "+33.6",
    "GR 44 1",
  ])("does not read %j", (text) => {
    expect(readPosition(text, OVER_SYDNEY)).toEqual({ error: "unreadable" });
  });
});

describe("readPosition says how it read", () => {
  // Mutation: always return the label, and a plain pair gets a line that only
  // repeats what was typed.
  it("has no read-back for a plain decimal pair", () => {
    expect(readPosition("-33.6290, 150.3156", null)).toEqual({
      latitude: -33.629,
      longitude: 150.3156,
      readsAs: null,
    });
    expect(readPosition("  -33.629,150.3156 ", null)).toEqual(
      expect.objectContaining({ readsAs: null }),
    );
  });

  // Mutation: compare against the unrounded point, and a pair typed past six
  // decimals shows no line though it was rounded.
  it("shows the read-back when the text was not the pair it reads as", () => {
    expect(readPosition("-33.12345678, 150.1", null)).toEqual({
      latitude: -33.123457,
      longitude: 150.1,
      readsAs: "-33.12346, 150.10000",
    });
  });

  // Mutation: null the read-back for any text that reads as a decimal pair,
  // and an inferred hemisphere or a swapped pair is not flagged.
  it("shows the read-back for an inferred sign and for a swapped pair", () => {
    expect(readPosition("33.6290 150.3156", OVER_SYDNEY)).toEqual({
      latitude: -33.629,
      longitude: 150.3156,
      readsAs: "-33.62900, 150.31560",
    });
    expect(readPosition("150.3156, -33.6290", null)).toEqual(
      expect.objectContaining({ readsAs: "-33.62900, 150.31560" }),
    );
    expect(readPosition("33.6290S 150.3156E", null)).toEqual(
      expect.objectContaining({ readsAs: "-33.62900, 150.31560" }),
    );
  });

  // Mutation: return null for a reference, and the zone a short reference was
  // read in is never shown; return the label alone, and where it is is not.
  it("shows the square a grid reference names and the point it is at", () => {
    const point = parseCoordinates("GR 441 103", OVER_SYDNEY)!;
    const read = readPosition("GR 441 103", OVER_SYDNEY);
    expect(read).toEqual(
      expect.objectContaining({
        readsAs: `${point.label} · ${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}`,
      }),
    );
    expect((read as { readsAs: string }).readsAs).toMatch(
      /^MGA 56 \d+ \d+ · -3\d\.\d{5}, 15\d\.\d{5}$/,
    );
  });
});

describe("readPosition rounds to six decimals", () => {
  // Mutation: no rounding, and a long pair keeps every digit it was given.
  it("keeps six", () => {
    expect(readPosition("-33.12345678, 150.1", null)).toEqual(
      is(-33.123457, 150.1),
    );
  });

  // Mutation: `Number(n.toFixed(6))` alone, and a pair that rounds to zero is
  // -0, which JSON and `Object.is` tell from 0.
  it("never returns -0", () => {
    const read = readPosition("0, -0.0000001", null);
    expect(read).toEqual(is(0, 0));
    expect(Object.is((read as { longitude: number }).longitude, 0)).toBe(true);
  });
});

describe("positionText", () => {
  // Mutation: toFixed(6) with no trailing-zero strip, and a stored -33.629
  // opens as "-33.629000".
  it("is a decimal pair at up to six decimals", () => {
    expect(positionText(-33.629, 150.3156)).toBe("-33.629, 150.3156");
    expect(positionText(-33.1234567, 150)).toBe("-33.123457, 150");
  });

  // Mutation: write every pair bare, and a point picked in France reads back
  // south of the equator on a form that opened over Sydney.
  it.each([
    [45.2, 5.7],
    [45.2, -111.9],
    [-33.629, 150.3156],
    [-13.5, -71.9],
    [0, 0],
  ])("reads back as itself over any map (%f, %f)", (latitude, longitude) => {
    const text = positionText(latitude, longitude);
    for (const reference of [OVER_SYDNEY, OVER_UTAH, null]) {
      expect(readPosition(text, reference)).toEqual({
        latitude,
        longitude,
        readsAs: null,
      });
    }
  });

  // Mutation: return "undefined, undefined" or "0, 0" for a point not
  // recorded.
  it("is empty without a point", () => {
    expect(positionText(null, 150)).toBe("");
    expect(positionText(-33, undefined)).toBe("");
  });

  // Mutation: format the pair differently from what the reader accepts, and
  // opening a place and saving moves it or flags it.
  it("reads back as the point it was made from, with no read-back line", () => {
    for (const [lat, lon] of [
      [-33.629, 150.3156],
      [0, 0],
      [40.123456, -111.9],
      [-0.000001, 179.999999],
    ])
      expect(readPosition(positionText(lat, lon), null)).toEqual({
        latitude: lat,
        longitude: lon,
        readsAs: null,
      });
  });
});

describe("positionMessage", () => {
  // Mutation: swap two entries, and a lonely number is told it is unreadable.
  it("says one thing for each way a text fails", () => {
    expect(positionMessage("empty")).toBe(PLACE_FORM.copy.positionMissing);
    expect(positionMessage("lonely")).toBe("Add the longitude after a comma.");
    expect(positionMessage("unreadable")).toBe(
      PLACE_FORM.copy.positionUnreadable,
    );
    // The example in the sentence is a position that reads.
    const example = /Try (.+)\.$/.exec(PLACE_FORM.copy.positionUnreadable)![1];
    expect(readPosition(example, null)).toEqual(
      expect.objectContaining({ readsAs: null }),
    );
  });
});
