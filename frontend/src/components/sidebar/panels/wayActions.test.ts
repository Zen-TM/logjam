import { describe, expect, it } from "vitest";
import { WAY_SHARE_VERB } from "@logjam/shared";
import {
  wayProperties,
  wayShareCandidate,
  wayVerbs,
  type WaySurface,
} from "./wayActions";
import type { WayItem } from "./waysModel";

type Subject = Pick<
  WayItem,
  | "kind"
  | "shared"
  | "placeId"
  | "viaPlace"
  | "hasOrigin"
  | "hasTrip"
  | "bounds"
>;

const route = (over: Partial<Subject> = {}): Subject => ({
  kind: "route",
  shared: false,
  viaPlace: false,
  hasOrigin: true,
  placeId: null,
  hasTrip: false,
  bounds: [150, -34, 151, -33],
  ...over,
});
const importFile = (over: Partial<Subject> = {}): Subject => ({
  kind: "import",
  shared: false,
  viaPlace: false,
  hasOrigin: true,
  placeId: null,
  hasTrip: false,
  bounds: [150, -34, 151, -33],
  ...over,
});
const ids = (
  subject: Subject,
  surface: WaySurface = "row",
  coversMap = false,
) => wayVerbs(subject, surface, coversMap).map((verb) => verb.id);

describe("wayVerbs", () => {
  // `PATCH /media/:id` and `POST /file-sends/from-media` take only a file that
  // says what it is; one attached in a place's form has no origin. Red when
  // the `hasOrigin` gate is dropped from `wayVerbs` or `wayProperties`.
  it("offers a file with no origin only Download and Delete among the file verbs", () => {
    const subject = importFile({ hasOrigin: false, placeId: "p1" });
    const offered = ids(subject);
    expect(offered).toEqual(
      expect.arrayContaining(["download", "delete", "openPlace"]),
    );
    expect(offered).not.toContain("rename");
    expect(offered).not.toContain("sendCopy");
    expect(wayProperties(subject).colour).toBe(false);
  });

  // The rule the three surfaces were drifting away from.
  it("gives a row and a detail page the same verbs but for Open", () => {
    const subject = route({ placeId: "p1" });
    expect(ids(subject, "row")).toEqual(["open", ...ids(subject, "detail")]);
  });

  // Mutation: drop `coversMap` from the test and a desk's way gets a button for
  // what the map beside it already shows; drop the `bounds` test and a way with
  // no extent offers a Show that fits nothing.
  it("offers Show on map where the page covers the map, to a way with an extent", () => {
    for (const surface of ["row", "detail"] as const) {
      expect(ids(route(), surface)).not.toContain("show");
      expect(ids(route(), surface, true)).toContain("show");
    }
    expect(ids(route({ bounds: null }), "row", true)).not.toContain("show");
    expect(ids(route(), "row", true).slice(0, 2)).toEqual(["open", "show"]);
  });

  it("offers a detail page no Open, because you are looking at it", () => {
    expect(ids(route(), "detail")).not.toContain("open");
  });

  it("withholds every write verb on a way shared with you", () => {
    const shared = ids(route({ shared: true }));
    expect(shared).not.toContain("edit");
    expect(shared).not.toContain("share");
    expect(shared).not.toContain("delete");
    expect(shared).not.toContain("rename");
  });

  // Reading is what a share allows, and a route's geometry is already here.
  it("still lets a sharee export a route", () => {
    expect(ids(route({ shared: true }))).toEqual(
      expect.arrayContaining(["exportGpx", "exportKml"]),
    );
  });

  // A sharee can keep a route without export-and-reimport.
  it("lets a sharee take their own copy of a route", () => {
    expect(ids(route({ shared: true }))).toContain("copy");
  });

  it("offers no copy of something already yours", () => {
    expect(ids(route())).not.toContain("copy");
  });

  // Verbs belong in the menu, not in the detail body.
  it("offers Remove on a way shared directly with you", () => {
    expect(ids(route({ shared: true }))).toContain("removeShare");
  });

  // The place's share is the only thing holding it: a Remove here would be a
  // control that cannot do what it says.
  it("offers no Remove on a way reached through someone's place", () => {
    const viaPlace = ids(
      route({ shared: true, viaPlace: true, placeId: "p1" }),
    );
    expect(viaPlace).not.toContain("removeShare");
    expect(viaPlace).not.toContain("copy");
    expect(viaPlace).not.toContain("copyAndRemove");
  });

  it("offers no Remove on something of your own", () => {
    expect(ids(route())).not.toContain("removeShare");
  });

  // Keeping it and dropping the share is one decision, so it is one verb —
  // otherwise it is two steps with a guess in the middle about whether the
  // copy survives the removal.
  it("offers saving a shared route and removing it in one verb", () => {
    expect(ids(route({ shared: true }))).toContain("copyAndRemove");
  });

  // Removing a share destroys nothing — the owner keeps their row — so it must
  // never wear the tone that says otherwise.
  it("puts Remove below the rule without marking it destructive", () => {
    const verbs = wayVerbs(route({ shared: true }), "row");
    const remove = verbs.find((verb) => verb.id === "removeShare");
    expect(remove?.separated).toBe(true);
    expect(remove?.danger).toBeUndefined();
  });

  it("puts the share-ending verbs last, in the order they escalate", () => {
    const list = ids(route({ shared: true }));
    expect(list.slice(-2)).toEqual(["copyAndRemove", "removeShare"]);
  });

  // A file on a shared place is media, and no copy endpoint takes one — so the
  // verb would 404 rather than do nothing.
  it("offers no copy of a shared file, which no endpoint can copy", () => {
    expect(ids(importFile({ shared: true }))).not.toContain("copy");
  });

  // Reverse is a button in the draw tool: it changes the geometry you are
  // looking at, so it belongs beside the other edits to that geometry.
  it("keeps Reverse out of every menu", () => {
    expect(ids(route())).not.toContain("reverse");
    expect(ids(route(), "detail")).not.toContain("reverse");
  });

  it("offers no editing of a file", () => {
    expect(ids(importFile())).not.toContain("edit");
  });

  // `POST /shares` admits route and topoJob (`SHARABLE_ENTITY_TYPES`),
  // so a file has nothing to share. Mutation:
  // drop the `WAY_SHARE_VERB` test from the share verb in `wayVerbs`.
  it("offers Share… on a route and on no kind of file", () => {
    expect(ids(route())).toContain("share");
    for (const kind of ["track", "import"] as const) {
      expect(ids(importFile({ kind }))).not.toContain("share");
    }
  });

  // A file is handed over as a copy instead, and a route never is: it is a
  // synced row, not a file. Mutation: drop the `WAY_SHARE_VERB` test from the
  // sendCopy verb in `wayVerbs`.
  it("offers Send a copy on an owned file and never on a route", () => {
    expect(ids(route())).not.toContain("sendCopy");
    for (const kind of ["track", "import"] as const) {
      expect(ids(importFile({ kind }))).toContain("sendCopy");
    }
  });

  // A track on a friend's place is visible, not theirs to hand on; the API
  // refuses it (`POST /file-sends/from-media` is owner only).
  it("withholds Send a copy on a file reached through someone's place", () => {
    expect(
      ids(importFile({ shared: true, viaPlace: true, placeId: "p1" })),
    ).not.toContain("sendCopy");
  });

  // Parity with Logjam GPS, whose assetActions.test.ts checks the same
  // declaration. Mutation: offer sendCopy on every owned way in `wayVerbs`,
  // ignoring WAY_SHARE_VERB.
  it("agrees with WAY_SHARE_VERB, the rule both clients share", () => {
    for (const kind of ["route", "track", "import"] as const) {
      const verbs = ids({ ...importFile(), kind });
      expect(verbs.includes("share"), kind).toBe(
        WAY_SHARE_VERB[kind] === "share",
      );
      expect(verbs.includes("sendCopy"), kind).toBe(
        WAY_SHARE_VERB[kind] === "sendCopy",
      );
    }
  });

  // Mutation: drop the `hasOrigin` or `shared` test from wayShareCandidate.
  it("goes in a bulk share by the verb its own menu offers", () => {
    for (const kind of ["route", "track", "import"] as const) {
      for (const shared of [false, true]) {
        for (const hasOrigin of kind === "route" ? [true] : [true, false]) {
          const way = { ...importFile(), kind, shared, hasOrigin };
          const candidate = wayShareCandidate({
            ...way,
            key: "k",
            id: "x",
            title: "Walk",
          });
          const verbs = ids(way);
          const what = JSON.stringify({ kind, shared, hasOrigin });
          expect(candidate.share != null, what).toBe(verbs.includes("share"));
          expect(candidate.sendCopy != null, what).toBe(
            verbs.includes("sendCopy"),
          );
        }
      }
    }
  });

  // A file's bytes are in S3 and this page has not downloaded them.
  it("offers export only where the geometry is already here", () => {
    expect(ids(importFile())).not.toContain("exportGpx");
    expect(ids(route())).toContain("exportGpx");
  });

  // Export writes a new file out of geometry the page holds; a file's bytes are
  // in S3, so getting them back is a download.
  it("offers a download of a file and an export of a route, never both", () => {
    expect(ids(importFile())).toContain("download");
    expect(ids(importFile())).not.toContain("exportGpx");
    expect(ids(route())).not.toContain("download");
    expect(ids(route())).toContain("exportGpx");
  });

  // The presigned URL is the caller's egress, and a file on someone else's
  // place is not theirs to pull.
  it("offers no download of a file it does not own", () => {
    expect(
      ids(importFile({ shared: true, viaPlace: true, placeId: "p1" })),
    ).not.toContain("download");
  });

  // Mutation: restore the `kind !== "route"` exclusion in `wayVerbs`.
  it("renames a file or a route in place", () => {
    expect(ids(importFile())).toContain("rename");
    expect(ids(route())).toContain("rename");
  });

  it("offers its place only when it has one", () => {
    expect(ids(route({ placeId: "p1" }))).toContain("openPlace");
    expect(ids(route())).not.toContain("openPlace");
  });

  // One verb on a recorded track's row and its page alike (shared/DESIGN.md
  // §9), at the same place in both lists: after the verbs that go to the way
  // and before the ones that act on it. Mutation: drop the `track` test from
  // the logTrip verb in `wayVerbs`, or push it to the end of the list.
  it("offers Log a trip on an owned track's row and page, after the openers", () => {
    const track = importFile({ kind: "track", placeId: "p1" });
    expect(ids(track, "row").slice(0, 3)).toEqual([
      "open",
      "openPlace",
      "logTrip",
    ]);
    expect(ids(track, "detail").slice(0, 2)).toEqual(["openPlace", "logTrip"]);
  });

  // Mutation: drop `!way.hasTrip` from the logTrip verb, and a recording with
  // a trip is offered one again.
  it("stops offering Log a trip on a recording that has a trip", () => {
    const track = importFile({ kind: "track", hasTrip: true });
    expect(ids(track, "row")).not.toContain("logTrip");
    expect(ids(track, "detail")).not.toContain("logTrip");
  });

  // A route is a plan and an import is somebody's walk with no day of its own;
  // a track on a friend's place is not the user's to copy into a trip.
  it("offers Log a trip on no other kind of way", () => {
    expect(ids(route())).not.toContain("logTrip");
    expect(ids(importFile())).not.toContain("logTrip");
    expect(
      ids(
        importFile({
          kind: "track",
          shared: true,
          viaPlace: true,
          placeId: "p1",
        }),
      ),
    ).not.toContain("logTrip");
  });

  it("marks only the destructive verb", () => {
    const danger = wayVerbs(route(), "row").filter((verb) => verb.danger);
    expect(danger.map((verb) => verb.id)).toEqual(["delete"]);
  });

  it("puts the destructive verb last", () => {
    const list = ids(route());
    expect(list[list.length - 1]).toBe("delete");
  });
});

describe("wayProperties", () => {
  it("lets the owner change a route's colour and nobody else", () => {
    expect(wayProperties(route()).colour).toBe(true);
    expect(wayProperties(route({ shared: true })).colour).toBe(false);
  });

  // PATCH /media/:id takes a palette colour for recolouring imports.
  it("lets the owner change an import's colour and nobody else", () => {
    expect(wayProperties(importFile()).colour).toBe(true);
    expect(wayProperties(importFile({ shared: true })).colour).toBe(false);
  });

  // The phone that made it takes the new colour at its next sync. Mutation:
  // limit files to `kind === "import"`.
  it("offers Colour on a recording of your own, never a friend's", () => {
    const track = { kind: "track" } as const;
    expect(wayProperties(importFile(track)).colour).toBe(true);
    expect(wayProperties(importFile({ ...track, shared: true })).colour).toBe(
      false,
    );
  });

  it("always says where a way lives", () => {
    expect(wayProperties(route()).place).toBe(true);
    expect(wayProperties(importFile({ shared: true })).place).toBe(true);
  });

  // The Layers overlays draw these files, so a per-item switch buried on a
  // detail page has nothing left to do.
  it("has no per-item visibility switch left to offer", () => {
    expect(wayProperties(importFile())).not.toHaveProperty("visibility");
  });
});
