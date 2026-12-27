import { describe, expect, it } from "vitest";

import {
  removeOccupantFirst,
  routeSlotDisplaceConfirm,
  routeSlotOccupant,
  slotFileVerb,
  canTakeFile,
  offersRecording,
  waySourceWrites,
} from "./routeSlot";
import type { MirrorMedia } from "../sync/mirrorStore";

const route = (id: string, name: string, placeId: string | null) => ({
  id,
  name,
  placeId,
});

const media = (
  id: string,
  linkedId: string,
  mediaType: string,
  filename: string | null,
  origin: MirrorMedia["origin"] = "import",
): MirrorMedia => ({
  id,
  linkedType: "place",
  linkedId,
  mediaType,
  filename,
  color: null,
  displayName: null,
  origin,
  metadata: {},
  fileSizeBytes: null,
  createdAt: "2026-08-22T00:00:00.000Z",
  syncState: "synced",
  localThumbPath: null,
  localDisplayPath: null,
});

const GPX = "application/gpx+xml";

describe("slotFileVerb", () => {
  // Mutation: return "delete" for every file, which loses the user's own
  // import or recording.
  it("deletes only a file uploaded onto the place", () => {
    const verb = (origin: MirrorMedia["origin"]) =>
      slotFileVerb(media("m1", "c1", GPX, "alpha-creek.gpx", origin));
    expect(verb("import")).toBe("unlink");
    expect(verb("track")).toBe("unlink");
    expect(verb(null)).toBe("delete");
  });
});

describe("routeSlotOccupant", () => {
  it("is null on an empty slot", () => {
    expect(
      routeSlotOccupant("c1", [route("r1", "Elsewhere", "c2")], []),
    ).toBeNull();
  });

  it("finds the drawn route linked to this place", () => {
    expect(
      routeSlotOccupant("c1", [route("r1", "Alpha Creek", "c1")], []),
    ).toEqual({ kind: "route", id: "r1", name: "Alpha Creek" });
  });

  it("finds the attached track file", () => {
    const file = media("m1", "c1", GPX, "alpha-creek.gpx");
    expect(routeSlotOccupant("c1", [], [file])).toEqual({
      kind: "file",
      media: file,
    });
  });

  it("ignores photos and other places' attachments", () => {
    expect(
      routeSlotOccupant(
        "c1",
        [],
        [
          media("m1", "c1", "image/jpeg", "photo.jpg"),
          media("m2", "c2", GPX, "other.gpx"),
        ],
      ),
    ).toBeNull();
  });

  it("ignores the route being moved, so it never displaces itself", () => {
    expect(
      routeSlotOccupant("c1", [route("r1", "Claustral", "c1")], [], "r1"),
    ).toBeNull();
  });

  it("still reports another route when the moved one is elsewhere", () => {
    expect(
      routeSlotOccupant(
        "c1",
        [route("r1", "Mine", "c2"), route("r2", "Incumbent", "c1")],
        [],
        "r1",
      ),
    ).toEqual({ kind: "route", id: "r2", name: "Incumbent" });
  });

  it("prefers the drawn route when both somehow occupy the slot", () => {
    expect(
      routeSlotOccupant(
        "c1",
        [route("r1", "Drawn", "c1")],
        [media("m1", "c1", GPX, "file.gpx")],
      ),
    ).toEqual({ kind: "route", id: "r1", name: "Drawn" });
  });
});

describe("routeSlotDisplaceConfirm", () => {
  it("asks nothing about a free slot", () => {
    expect(routeSlotDisplaceConfirm("Claustral", null)).toBeNull();
  });

  it("promises a displaced route survives", () => {
    expect(
      routeSlotDisplaceConfirm("Claustral", {
        kind: "route",
        id: "r1",
        name: "Old line",
      }),
    ).toEqual({
      confirmTitle: "Claustral already has a route",
      confirmBody: "“Old line” will be unlinked, but the route is kept.",
      confirmLabel: "Replace",
      tone: "filled",
    });
  });

  it("promises a displaced file is KEPT — it is unlinked, not deleted", () => {
    // Displacing a file unlinks it; the underlying file in Saved is preserved.
    const confirm = routeSlotDisplaceConfirm("Claustral", {
      kind: "file",
      media: media("m1", "c1", GPX, "old.gpx"),
    });
    expect(confirm?.confirmBody).toBe(
      "“old.gpx” will be unlinked, but the file is kept in Saved.",
    );
    expect(confirm?.confirmBody).not.toContain("deleted");
  });

  // A file uploaded from Logjam Web has no origin: the API will not unlink it
  // (400), so replacing it deletes it, and the confirm has to say so.
  it("says an uploaded file (no origin) will be deleted, in the destructive tone", () => {
    const confirm = routeSlotDisplaceConfirm("Claustral", {
      kind: "file",
      media: media("m1", "c1", GPX, "web.gpx", null),
    });
    expect(confirm?.confirmBody).toBe(
      "“web.gpx” was uploaded to this place and will be deleted.",
    );
    expect(confirm?.tone).toBe("destructive");
  });

  it("names an unnamed file rather than saying “null”", () => {
    const confirm = routeSlotDisplaceConfirm("Claustral", {
      kind: "file",
      media: media("m1", "c1", GPX, null),
    });
    expect(confirm?.confirmBody).toContain("“Untitled file”");
  });
});

describe("waySourceWrites", () => {
  // Mutation: make a recording write a route again, and it is displaced in the
  // wrong order and cannot name the upload it replaces.
  it("writes media for an import, a recording and a picked file", () => {
    expect(waySourceWrites("import")).toBe("media");
    expect(waySourceWrites("file")).toBe("media");
    expect(waySourceWrites("route")).toBe("route");
    expect(waySourceWrites("track")).toBe("media");
    expect(waySourceWrites("draw")).toBe("route");
  });
});

// Mutation: drop either arm, and a file on another place is offered (moving it
// hides it from that place's sharees), or this place's own vanishes.
describe("offersRecording", () => {
  // Mutation: ignore `canAttach` when there is a file, and a one-point
  // recording is listed with nothing to run when tapped.
  it("leaves out a recording too short to attach, backed up or not", () => {
    expect(offersRecording(false, { linkedId: null }, "c1")).toBe(false);
    expect(offersRecording(false, undefined, "c1")).toBe(false);
    expect(offersRecording(true, undefined, "c1")).toBe(true);
    expect(offersRecording(true, { linkedId: null }, "c1")).toBe(true);
    expect(offersRecording(true, { linkedId: "c2" }, "c1")).toBe(false);
  });
});

describe("canTakeFile", () => {
  it("takes a free file and this place's own, as Logjam Web does", () => {
    expect(canTakeFile(null, "c1")).toBe(true);
    expect(canTakeFile("c1", "c1")).toBe(true);
    expect(canTakeFile("c2", "c1")).toBe(false);
    expect(canTakeFile("c2", null)).toBe(false);
    expect(canTakeFile(null, null)).toBe(true);
  });
});

describe("removeOccupantFirst", () => {
  const file = {
    kind: "file",
    media: media("m1", "c1", GPX, "old.gpx"),
  } as const;
  const drawn = { kind: "route", id: "r1", name: "Old line" } as const;

  it("removes a file first when another file is going in — the API 409s otherwise", () => {
    expect(removeOccupantFirst("media", file)).toBe(true);
  });

  it("writes the link first in every other case", () => {
    expect(removeOccupantFirst("route", file)).toBe(false);
    expect(removeOccupantFirst("media", drawn)).toBe(false);
    expect(removeOccupantFirst("route", drawn)).toBe(false);
    expect(removeOccupantFirst("media", null)).toBe(false);
    expect(removeOccupantFirst("route", null)).toBe(false);
  });
});
