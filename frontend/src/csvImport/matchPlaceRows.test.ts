import { describe, expect, it } from "vitest";
import type { MatchCandidate } from "@logjam/shared";
import {
  matchPlaceRows,
  placeRowKey,
  resolvePlaceRows,
  waypointRows,
} from "./matchPlaceRows";

// Made-up spots: the first and third are 3 km apart or more from the existing
// place, the second is on it.
const EXISTING: MatchCandidate = {
  id: "existing-anchor",
  name: "Anchor",
  altNames: [],
  latitude: -33.5,
  longitude: 150.5,
};
const WAYPOINTS = waypointRows(
  [
    { name: "Anchor", latitude: -33.1, longitude: 150.1 },
    { name: "Anchor", latitude: -33.5, longitude: 150.5 },
    { name: "Anchor", latitude: -33.9, longitude: 150.9 },
  ],
  [],
);

describe("matchPlaceRows", () => {
  // Mutation: key `matchPlaceRows` by `row.sourceName.toLowerCase()` again, and
  // the second "Anchor" decides all three.
  it("matches each row on its own when a file repeats a name", () => {
    const matches = matchPlaceRows(WAYPOINTS, [EXISTING]);
    const [far, near, farther] = WAYPOINTS.map(placeRowKey);
    expect(matches.autoMergeId).toEqual({ [near]: "existing-anchor" });
    expect(matches.decisions[far]).toEqual({ kind: "create" });
    expect(matches.decisions[farther]).toEqual({ kind: "create" });
  });

  // Mutation: key `resolvePlaceRows` by name, and a merge chosen for one
  // "Anchor" folds the others into the same place.
  it("merges only the row a decision was made for", () => {
    const matches = matchPlaceRows(WAYPOINTS, []);
    const [, near] = WAYPOINTS.map(placeRowKey);
    matches.decisions[near] = { kind: "link", id: "existing-anchor" };
    expect(
      resolvePlaceRows(WAYPOINTS, matches).map((r) => r.resolution),
    ).toEqual([
      { kind: "create" },
      { kind: "merge", placeId: "existing-anchor" },
      { kind: "create" },
    ]);
  });

  it("creates everything when there is nothing to match, with no review", () => {
    const matches = matchPlaceRows(WAYPOINTS, []);
    expect(Object.keys(matches.options)).toEqual([]);
    expect(Object.keys(matches.autoMergeId)).toEqual([]);
  });

  it("turns planned places into rows carrying name and position", () => {
    expect(WAYPOINTS[1]).toEqual({
      rowIndex: 1,
      sourceName: "Anchor",
      input: { name: "Anchor", latitude: -33.5, longitude: 150.5 },
    });
  });

  // Mutation: drop plannedPlaceDetails from waypointRows.
  it("carries a point's notes, names, sources and accepted attributes", () => {
    const [row] = waypointRows(
      [
        {
          name: "Made-up Falls",
          latitude: -33.5,
          longitude: 150.5,
          notes: "Two anchors",
          altNames: ["Pretend Falls"],
          sources: [["Example", "https://example.com"]],
          fields: { depth: 4, unknown: "x" },
        },
      ],
      [{ key: "depth", label: "Depth", type: "integer" }],
    );
    expect(row.input).toEqual({
      name: "Made-up Falls",
      latitude: -33.5,
      longitude: 150.5,
      notes: "Two anchors",
      altNames: ["Pretend Falls"],
      fieldValues: {
        depth: 4,
        _sources: [["Example", "https://example.com"]],
      },
    });
  });
});
