import { describe, it, expect } from "vitest";
import {
  matchCandidatesOfType,
  normalizePlaceName,
  damerauLevenshtein,
  nameTier,
  matchPlace,
  matchTripPlace,
  defaultsToMergeOnImport,
  MERGE_DEFAULT_DIST_M,
  type MatchCandidate,
  type ScoredCandidate,
} from "./placeMatch.js";

// A reference point in the Blue Mountains; offsets keep candidates either very
// close (auto) or far (review) without hand-tuning real coords.
const BASE_LAT = -33.5;
const BASE_LNG = 150.3;
// ~50 m north — inside AUTO_LINK_DIST_M (250 m).
const NEAR_LAT = -33.49955;
const NEAR_LNG = 150.3;
// ~500 m north — beyond AUTO_LINK_DIST_M (250 m) but inside the wider
// EXACT_NAME_AUTO_DIST_M (2000 m). Models cross-dataset coord disagreement.
const MID_LAT = -33.4955;
const MID_LNG = 150.3;
// ~5.5 km north — beyond NAME_MATCH_DIST_M, well outside auto.
const FAR_LAT = -33.45;
const FAR_LNG = 150.3;

function candidate(
  id: string,
  name: string,
  latitude = BASE_LAT,
  longitude = BASE_LNG,
  altNames: string[] = [],
): MatchCandidate {
  return { id, name, altNames, latitude, longitude };
}

describe("normalizePlaceName", () => {
  it("despaces and strips type words", () => {
    const n = normalizePlaceName("Ball Race Canyon");
    expect(n.base).toBe("ball race");
    expect(n.baseDespaced).toBe("ballrace");
    expect(n.qualifiers.size).toBe(0);
  });

  it("strips noise words", () => {
    expect(normalizePlaceName("Bell Creek Complete").base).toBe("bell");
  });

  it("extracts and relocates qualifiers, mapping abbreviations", () => {
    const a = normalizePlaceName("Upper Deanes Creek");
    const b = normalizePlaceName("Deanes Creek (Upper)");
    expect(a.base).toBe("deanes");
    expect(b.base).toBe("deanes");
    expect([...a.qualifiers]).toEqual(["upper"]);
    expect([...b.qualifiers]).toEqual(["upper"]);
  });

  it("converts number words to digits", () => {
    expect(normalizePlaceName("Wollangambe One").base).toBe("wollangambe 1");
  });

  it("captures a non-qualifier parenthetical as a location hint", () => {
    const n = normalizePlaceName("Tunnel (Newnes Plateau)");
    expect(n.base).toBe("tunnel");
    expect(n.locationHint).toBe("newnes plateau");
  });

  it("removes apostrophes and normalizes ampersand", () => {
    const n = normalizePlaceName("Du Faur's & Co");
    expect(n.tokens).toContain("and");
    expect(n.base.includes("'")).toBe(false);
  });

  it("does not empty the base when every token is a type word", () => {
    expect(normalizePlaceName("Tunnel").base).toBe("tunnel");
  });
});

describe("damerauLevenshtein", () => {
  it("is zero for identical strings", () => {
    expect(damerauLevenshtein("claustral", "claustral")).toBe(0);
  });
  it("counts a single substitution as 1", () => {
    expect(damerauLevenshtein("sassafrass", "sassafras")).toBe(1);
  });
  it("counts an adjacent transposition as 1", () => {
    expect(damerauLevenshtein("clasutral", "claustral")).toBe(1);
  });
  it("handles empty strings", () => {
    expect(damerauLevenshtein("", "abc")).toBe(3);
    expect(damerauLevenshtein("abc", "")).toBe(3);
  });
});

describe("nameTier", () => {
  it("exact when despaced bases and qualifiers match", () => {
    expect(
      nameTier(
        normalizePlaceName("Bubble-Bath"),
        normalizePlaceName("Bubble Bath"),
      ),
    ).toBe("exact");
  });
  it("typo within edit distance with equal qualifiers", () => {
    expect(
      nameTier(
        normalizePlaceName("Sassafrass"),
        normalizePlaceName("Sassafras"),
      ),
    ).toBe("typo");
  });
  it("qualifier-mismatch when bases match but qualifiers differ", () => {
    expect(
      nameTier(
        normalizePlaceName("Bowens Creek South"),
        normalizePlaceName("Bowens Creek North"),
      ),
    ).toBe("qualifier-mismatch");
  });
  it("none for unrelated names", () => {
    expect(
      nameTier(
        normalizePlaceName("Claustral"),
        normalizePlaceName("Glow Worm"),
      ),
    ).toBe("none");
  });

  // Numbers are identity, not spelling. Without the number-token rule these
  // bases ("wollangambe 1" / "wollangambe 2") are one edit apart and read as a
  // typo, silently merging two different places.
  it("none when number tokens differ", () => {
    expect(
      nameTier(
        normalizePlaceName("Wollangambe Two"),
        normalizePlaceName("Wollangambe One"),
      ),
    ).toBe("none");
  });
  it("none when a number word and a digit disagree", () => {
    expect(
      nameTier(
        normalizePlaceName("Wollangambe Two"),
        normalizePlaceName("Wollangambe 1"),
      ),
    ).toBe("none");
  });
  it("none when only one side carries a number", () => {
    expect(
      nameTier(
        normalizePlaceName("Wollangambe Complete"),
        normalizePlaceName("Wollangambe One"),
      ),
    ).toBe("none");
  });
  it("none for a bare name against a numbered one", () => {
    expect(
      nameTier(
        normalizePlaceName("Wollangambe"),
        normalizePlaceName("Wollangambe Two"),
      ),
    ).toBe("none");
  });
  it("exact when a number word and its digit agree", () => {
    expect(
      nameTier(
        normalizePlaceName("Wollangambe One"),
        normalizePlaceName("Wollangambe 1"),
      ),
    ).toBe("exact");
  });
  it("still tolerates a genuine typo alongside matching numbers", () => {
    expect(
      nameTier(
        normalizePlaceName("Wollangambe Two"),
        normalizePlaceName("Wollangambee Two"),
      ),
    ).toBe("typo");
  });
  // Mutation: drop the full-name comparison in nameTier and the first case
  // reads "none" again, because the misspelt type word stays in its base.
  it("typo when a type word is misspelt within one edit", () => {
    const tier = (a: string, b: string) =>
      nameTier(normalizePlaceName(a), normalizePlaceName(b));
    expect(tier("Grand Canyn", "Grand Canyon")).toBe("typo");
    expect(tier("Grand Canyon", "Grand Canyn")).toBe("typo");
    expect(tier("Bowens Creel", "Bowens Creek")).toBe("typo");
    expect(tier("Grand Canyn", "Grand Canyon Exit")).toBe("typo");
    expect(tier("Bowens Creel", "Bowens")).toBe("none");
  });
  // Mutation: compare the full names under `threshold + 1`, and Smiths Canyn /
  // Smithe Canyon reads "typo".
  it("a misspelt type word spends the name's edit budget", () => {
    const tier = (a: string, b: string) =>
      nameTier(normalizePlaceName(a), normalizePlaceName(b));
    // A short name has one edit, and the type word took it.
    expect(tier("Smiths Canyn", "Smithe Canyon")).toBe("none");
    expect(tier("Smiths Canyn", "Smythe Canyon")).toBe("none");
    // A long name has two: one each is still a typo, three is not.
    expect(tier("Smithsonian Canyn", "Smithsonyan Canyon")).toBe("typo");
    expect(tier("Smithsonian Canyn", "Smythsonyan Canyon")).toBe("none");
    expect(tier("Grand Canyn", "Grand Gorge")).toBe("none");
    // Qualifiers and numbers still decide identity.
    expect(tier("Bowens Creel North", "Bowens Creek South")).toBe(
      "qualifier-mismatch",
    );
    expect(tier("Wollangambe Canyn One", "Wollangambe Canyon Two")).toBe(
      "none",
    );
  });
  it("still tolerates a genuine typo when neither name has a number", () => {
    expect(
      nameTier(
        normalizePlaceName("Clasutral"),
        normalizePlaceName("Claustral Canyon"),
      ),
    ).toBe("typo");
  });
});

// The 19 positive corpus pairs. CSV/place imports carry coords, so
// every one resolves to "auto".
describe("matchPlace — 19 positive corpus pairs (with coords)", () => {
  const cases: Array<{ input: string; candidates: MatchCandidate[] }> = [
    { input: "Ballrace", candidates: [candidate("c", "Ball Race Canyon")] },
    {
      input: "Bell Creek Complete",
      candidates: [candidate("c", "Bell Creek")],
    },
    {
      input: "Bowens Creek South Complete",
      candidates: [candidate("c", "Bowens Creek South")],
    },
    {
      input: "Box Creek",
      candidates: [
        candidate("c", "Box Creek Canyon"),
        candidate("far", "Box (Coorongooba)", FAR_LAT, FAR_LNG),
      ],
    },
    { input: "Bubble-Bath", candidates: [candidate("c", "Bubble Bath")] },
    {
      input: "Bungleboori South Branch (Upper)",
      candidates: [candidate("c", "Bungleboori South (Upper)")],
    },
    { input: "Carrols", candidates: [candidate("c", "Carrolls Creek")] },
    { input: "Clasutral", candidates: [candidate("c", "Claustral Creek")] },
    { input: "Hand Over Hand", candidates: [candidate("c", "Hand-over-Hand")] },
    {
      input: "Hole-in-the-Wall",
      candidates: [candidate("c", "Hole in the Wall")],
    },
    { input: "Looking-Glass", candidates: [candidate("c", "Looking Glass")] },
    { input: "Sassafrass", candidates: [candidate("c", "Sassafras")] },
    {
      input: "Tunnel",
      candidates: [candidate("c", "Tunnel (Newnes Plateau)")],
    },
    {
      input: "Upper Deanes Creek",
      candidates: [candidate("c", "Deanes Creek (Upper)")],
    },
    {
      input: "Upper Wollangambe",
      candidates: [candidate("c", "Wollangambe (Upper)")],
    },
    {
      input: "Waterfall Creek",
      candidates: [
        candidate("c", "Waterfall Creek"),
        candidate("far1", "Waterfall Creek", FAR_LAT, FAR_LNG),
      ],
    },
    { input: "Wollangambe One", candidates: [candidate("c", "Wollangambe 1")] },
    {
      input: "Middle Chistys Creek",
      candidates: [candidate("c", "Christys Creek (Middle)")],
    },
    { input: "Honey Comb", candidates: [candidate("c", "Honeycomb Canyon")] },
  ];

  for (const { input, candidates } of cases) {
    it(`${input} -> auto`, () => {
      const result = matchPlace(
        { name: input, latitude: NEAR_LAT, longitude: NEAR_LNG },
        candidates,
      );
      expect(result.confidence).toBe("auto");
      expect(result.best?.candidate.id).toBe("c");
    });
  }
});

describe("matchPlace — negative and ambiguity cases", () => {
  it("qualifier-mismatch (South vs North) -> none", () => {
    const result = matchPlace(
      { name: "Bowens Creek South", latitude: NEAR_LAT, longitude: NEAR_LNG },
      [candidate("c", "Bowens Creek North")],
    );
    expect(result.confidence).toBe("none");
    expect(result.best).toBeNull();
  });

  it("name match with coords >5km apart -> review, never auto", () => {
    const result = matchPlace(
      { name: "Tunnel", latitude: BASE_LAT, longitude: BASE_LNG },
      [candidate("c", "Tunnel", FAR_LAT, FAR_LNG)],
    );
    expect(result.confidence).toBe("review");
  });

  it("ambiguous no-coords (three Waterfall Creeks) -> review", () => {
    const result = matchPlace({ name: "Waterfall Creek" }, [
      candidate("a", "Waterfall Creek"),
      candidate("b", "Waterfall Creek"),
      candidate("c", "Waterfall Creek"),
    ]);
    expect(result.confidence).toBe("review");
    expect(result.candidates.length).toBe(3);
  });

  it("single exact name with no coords -> auto", () => {
    const result = matchPlace({ name: "Claustral" }, [
      candidate("c", "Claustral Creek"),
    ]);
    expect(result.confidence).toBe("auto");
  });

  it("typo with no coords -> review (no corroboration)", () => {
    const result = matchPlace({ name: "Sassafrass" }, [
      candidate("c", "Sassafras"),
    ]);
    expect(result.confidence).toBe("review");
  });

  it("no candidate -> none", () => {
    const result = matchPlace(
      { name: "Nonexistent", latitude: NEAR_LAT, longitude: NEAR_LNG },
      [candidate("c", "Claustral")],
    );
    expect(result.confidence).toBe("none");
  });

  it("Box Creek prefers the near exact over the far same-stem", () => {
    const result = matchPlace(
      { name: "Box Creek", latitude: NEAR_LAT, longitude: NEAR_LNG },
      [
        candidate("near", "Box Creek Canyon"),
        candidate("far", "Box Creek", FAR_LAT, FAR_LNG),
      ],
    );
    // Two exact candidates but only one is close -> auto on the near one.
    expect(result.confidence).toBe("auto");
    expect(result.best?.candidate.id).toBe("near");
  });

  it("exact name with coords ~500m apart -> auto (tolerates cross-dataset coord drift)", () => {
    // The places.csv/RopeWiki scenario: identical name, coords a few hundred
    // metres apart because the two datasets pin different reference points.
    const result = matchPlace(
      { name: "Constance Gorge", latitude: BASE_LAT, longitude: BASE_LNG },
      [candidate("c", "Constance Gorge", MID_LAT, MID_LNG)],
    );
    expect(result.confidence).toBe("auto");
    expect(result.best?.candidate.id).toBe("c");
  });

  it("two exact names both within the wide radius -> review (genuine ambiguity)", () => {
    const result = matchPlace(
      { name: "Twin", latitude: BASE_LAT, longitude: BASE_LNG },
      [
        candidate("a", "Twin", NEAR_LAT, NEAR_LNG),
        candidate("b", "Twin", MID_LAT, MID_LNG),
      ],
    );
    expect(result.confidence).toBe("review");
  });

  it("typo tier still requires the tight 250m radius (no widening)", () => {
    // "Sassafrass" -> "Sassafras" is a typo, not exact. At ~500m it must stay
    // review — only exact names get the wide auto radius.
    const result = matchPlace(
      { name: "Sassafrass", latitude: BASE_LAT, longitude: BASE_LNG },
      [candidate("c", "Sassafras", MID_LAT, MID_LNG)],
    );
    expect(result.confidence).toBe("review");
  });
});

describe("defaultsToMergeOnImport", () => {
  function scored(
    distanceMeters: number | null,
    tier: "exact" | "typo" = "typo",
  ): ScoredCandidate {
    return { candidate: candidate("c", "Whatever"), tier, distanceMeters };
  }

  it("defaults to merge just inside the threshold", () => {
    expect(defaultsToMergeOnImport(scored(MERGE_DEFAULT_DIST_M - 1))).toBe(
      true,
    );
  });

  it("defaults to merge exactly at the threshold (inclusive)", () => {
    expect(defaultsToMergeOnImport(scored(MERGE_DEFAULT_DIST_M))).toBe(true);
  });

  it("defaults to create-as-new just beyond the threshold", () => {
    expect(defaultsToMergeOnImport(scored(MERGE_DEFAULT_DIST_M + 1))).toBe(
      false,
    );
  });

  // A name-similar place 1.8 km away stays on the review list as an option,
  // but does not default to merge.
  it("defaults to create-as-new for a name-similar match 1.8 km away", () => {
    expect(defaultsToMergeOnImport(scored(1800))).toBe(false);
  });

  it("defaults to create-as-new when the candidate is beyond the coarse bbox", () => {
    expect(defaultsToMergeOnImport(scored(Number.POSITIVE_INFINITY))).toBe(
      false,
    );
  });

  // No coords is not corroboration. Distance is never null on the place-import
  // path (rows require lat/lng), but the rule must not read "unknown" as "near".
  it("defaults to create-as-new when there is no distance to corroborate with", () => {
    expect(defaultsToMergeOnImport(scored(null))).toBe(false);
  });

  it("defaults to create-as-new when there is no match at all", () => {
    expect(defaultsToMergeOnImport(null)).toBe(false);
  });

  it("applies to exact-tier matches too, not just typo-tier", () => {
    expect(defaultsToMergeOnImport(scored(1800, "exact"))).toBe(false);
    expect(defaultsToMergeOnImport(scored(100, "exact"))).toBe(true);
  });

  // End-to-end through the matcher: a surfaced (review) row far from its only
  // name match must not arrive pre-selected to merge.
  it("a review-tier match ~500 m out defaults to create-as-new", () => {
    const result = matchPlace(
      { name: "Sassafrass", latitude: BASE_LAT, longitude: BASE_LNG },
      [candidate("c", "Sassafras", MID_LAT, MID_LNG)],
    );
    expect(result.confidence).toBe("review");
    expect(defaultsToMergeOnImport(result.best)).toBe(false);
  });

  it("a review-tier match ~50 m out still defaults to merge", () => {
    // Two typo candidates: one near, one far -> review (no auto), but the best
    // is close enough that pre-selecting the merge is still the right default.
    const result = matchPlace(
      { name: "Sassafrass", latitude: BASE_LAT, longitude: BASE_LNG },
      [
        candidate("near", "Sassafras", NEAR_LAT, NEAR_LNG),
        candidate("far", "Sassafras", FAR_LAT, FAR_LNG),
      ],
    );
    expect(result.best?.candidate.id).toBe("near");
    expect(defaultsToMergeOnImport(result.best)).toBe(true);
  });
});

// Mutation that turns it red: dropping the `ownName` tie-break in matchPlace.
it("guesses the place whose own name is the row's, with nothing else to go on", () => {
  const r = matchTripPlace("Box Creek Canyon", [
    candidate("stripped", "Box (Corrongooba)"),
    { ...candidate("alt", "Sleeper"), altNames: ["Box Creek Canyon"] },
    candidate("own", "Box Creek Canyon"),
  ]);
  expect(r.confidence).toBe("review");
  expect(r.best?.candidate.id).toBe("own");
});

// Mutation that turns it red: dropping the `fits.length === 1` test (a
// numbered twin then pre-selects), or the `confidence !== "none"` early return
// (an exact match is then re-scored as a prefix).
describe("matchTripPlace", () => {
  const one = candidate("1", "Wollangambe One");
  const two = candidate("2", "Wollangambe Two");

  it("offers the one place a bare name starts", () => {
    const r = matchTripPlace("Wollangambe", [
      one,
      candidate("3", "Grand Canyon"),
    ]);
    expect(r.confidence).toBe("review");
    expect(r.best?.candidate.id).toBe("1");
  });

  it("offers every fit without choosing when several start with the name", () => {
    const r = matchTripPlace("Wollangambe", [one, two]);
    expect(r.confidence).toBe("review");
    expect(r.best).toBeNull();
    expect(r.candidates.map((c) => c.candidate.id)).toEqual(["1", "2"]);
  });

  it("keeps an exact match and refuses a mid-word prefix", () => {
    expect(matchTripPlace("Wollangambe One", [one, two]).confidence).toBe(
      "auto",
    );
    expect(matchTripPlace("Wollan", [one]).confidence).toBe("none");
  });
});

describe("matchCandidatesOfType", () => {
  // Mutation that turns it red: return `places` unfiltered.
  it("offers only places of the import's type", () => {
    const places = [
      { id: "a", placeTypeId: "canyon" },
      { id: "b", placeTypeId: "marker" },
    ];
    expect(matchCandidatesOfType(places, "marker")).toEqual([places[1]]);
    expect(matchCandidatesOfType(places, "new-type")).toEqual([]);
  });
});
