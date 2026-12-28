import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_ROUTES_PER_PLACE,
  WayRefusedError,
  WayRemovalError,
} from "@logjam/shared";
import { fillRouteSlot } from "./fillRouteSlot";
import type { MirrorMedia } from "../sync/mirrorStore";

const calls = vi.hoisted(() => ({
  confirm: vi.fn(async () => true),
  deleteMediaLocal: vi.fn(async () => {}),
  linkStandaloneMediaLocal: vi.fn(async () => {}),
  queuedLinkReplaces: vi.fn(async (): Promise<string | undefined> => undefined),
}));
vi.mock("../ui", () => ({ confirm: calls.confirm }));
vi.mock("../sync/mediaUpload", () => ({
  deleteMediaLocal: calls.deleteMediaLocal,
  linkStandaloneMediaLocal: calls.linkStandaloneMediaLocal,
  queuedLinkReplaces: calls.queuedLinkReplaces,
}));

const file = (origin: MirrorMedia["origin"]) =>
  ({
    kind: "file",
    media: {
      id: "m1",
      filename: "old.gpx",
      displayName: null,
      origin,
      linkedId: "p1",
    } as MirrorMedia,
  }) as const;

beforeEach(() => vi.clearAllMocks());

describe("fillRouteSlot", () => {
  // Mutation: unlink every file occupant, and a file uploaded from Logjam Web
  // (no origin) gets an unlink the API refuses, leaving the place with two.
  it("deletes a file uploaded onto the place and unlinks an import", async () => {
    await fillRouteSlot({
      placeName: "P",
      routesHeld: 0,
      source: "route",
      occupant: file(null),
      write: async () => {},
    });
    expect(calls.deleteMediaLocal).toHaveBeenCalledTimes(1);
    expect(calls.linkStandaloneMediaLocal).not.toHaveBeenCalled();

    vi.clearAllMocks();
    await fillRouteSlot({
      placeName: "P",
      routesHeld: 0,
      source: "route",
      occupant: file("import"),
      write: async () => {},
    });
    expect(calls.linkStandaloneMediaLocal).toHaveBeenCalledWith("m1", null);
    expect(calls.deleteMediaLocal).not.toHaveBeenCalled();
  });

  // Mutation: delete the upload before the write again (the old delete-first
  // branch), and a refused link leaves the place with no route.
  it("names an uploaded file as replaced by a file source instead of deleting it", async () => {
    for (const source of ["file", "import"] as const) {
      vi.clearAllMocks();
      const write = vi.fn(async (_replaces?: string) => {});
      await fillRouteSlot({
        placeName: "P",
        routesHeld: 0,
        source,
        occupant: file(null),
        write,
      });
      expect(write).toHaveBeenCalledWith("m1");
      expect(calls.deleteMediaLocal).not.toHaveBeenCalled();
      expect(calls.linkStandaloneMediaLocal).not.toHaveBeenCalled();
    }
  });

  // Mutation: pass the id for an import occupant too, and the API answers 400
  // to a `replaces` that is not an upload.
  it("names nothing when the occupant is an import, and unlinks it first", async () => {
    const write = vi.fn(async (_replaces?: string) => {});
    await fillRouteSlot({
      placeName: "P",
      routesHeld: 0,
      source: "import",
      occupant: file("import"),
      write,
    });
    expect(write).toHaveBeenCalledWith(undefined);
    expect(calls.linkStandaloneMediaLocal).toHaveBeenCalledWith("m1", null);
  });

  // Mutation: let the removal's rejection through as it is, and the user is
  // told nothing was set when the new route is already on the place.
  it("says the new way landed when the removal after it fails", async () => {
    calls.linkStandaloneMediaLocal.mockRejectedValueOnce(new Error("x"));
    const write = vi.fn(async () => {});
    await expect(
      fillRouteSlot({
        placeName: "P",
        routesHeld: 0,
        source: "route",
        occupant: file("import"),
        write,
      }),
    ).rejects.toBeInstanceOf(WayRemovalError);
    expect(write).toHaveBeenCalledTimes(1);
  });

  // Mutation: drop the cap check, and a route queued offline onto a full place
  // is refused by the API long after the user was told it landed.
  it("refuses a drawn route onto a full place before asking anything", async () => {
    const write = vi.fn(async () => {});
    await expect(
      fillRouteSlot({
        placeName: "P",
        routesHeld: MAX_ROUTES_PER_PLACE,
        source: "route",
        occupant: file("import"),
        write,
      }),
    ).rejects.toBeInstanceOf(WayRefusedError);
    expect(calls.confirm).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it("writes nothing when the user cancels the confirm", async () => {
    calls.confirm.mockResolvedValueOnce(false);
    const write = vi.fn(async () => {});
    expect(
      await fillRouteSlot({
        placeName: "P",
        routesHeld: 0,
        source: "route",
        occupant: file("import"),
        write,
      }),
    ).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  // Mutation: run `prepare` after the removal (or inside `write`), and a
  // recording that cannot be registered leaves the place with no way.
  it("displaces nothing when preparing the new way fails", async () => {
    await expect(
      fillRouteSlot({
        placeName: "P",
        routesHeld: 0,
        source: "track",
        occupant: file("import"),
        prepare: () => Promise.reject(new Error("disk full")),
        write: async () => {},
      }),
    ).rejects.toThrow("disk full");
    expect(calls.linkStandaloneMediaLocal).not.toHaveBeenCalled();
  });

  // Mutation: drop the relink, and a link that throws after the old file was
  // taken off leaves the place with no way.
  it("puts the old file back when the link throws after its removal", async () => {
    await expect(
      fillRouteSlot({
        placeName: "P",
        routesHeld: 0,
        source: "track",
        occupant: file("import"),
        write: () => Promise.reject(new Error("x")),
      }),
    ).rejects.toThrow("x");
    expect(calls.linkStandaloneMediaLocal.mock.calls).toEqual([
      ["m1", null],
      ["m1", "p1", undefined],
    ]);
  });

  // Mutation: relink without the unsent link's `replaces`, and the API refuses
  // it (409) for the upload still on the place.
  it("puts the old file back with the upload its unsent link replaces", async () => {
    calls.queuedLinkReplaces.mockResolvedValueOnce("upload-1");
    await expect(
      fillRouteSlot({
        placeName: "P",
        routesHeld: 0,
        source: "file",
        occupant: file("import"),
        write: () => Promise.reject(new Error("x")),
      }),
    ).rejects.toThrow("x");
    expect(calls.linkStandaloneMediaLocal).toHaveBeenLastCalledWith(
      "m1",
      "p1",
      "upload-1",
    );
  });

  // Mutation: drop `movedFrom` from the confirm, and a file leaves its place
  // without a word; ask twice, and a taken target gets two confirms.
  it("asks once before moving a file off another place", async () => {
    for (const occupant of [null, file("import")]) {
      vi.clearAllMocks();
      calls.confirm.mockResolvedValueOnce(false);
      const write = vi.fn(async () => {});
      expect(
        await fillRouteSlot({
          placeName: "P",
          routesHeld: 0,
          source: "import",
          occupant,
          movedFrom: "Claustral",
          write,
        }),
      ).toBe(false);
      expect(calls.confirm).toHaveBeenCalledTimes(1);
      expect(calls.confirm).toHaveBeenCalledWith(
        expect.objectContaining({
          confirmBody: expect.stringContaining("Claustral"),
        }),
      );
      expect(write).not.toHaveBeenCalled();
    }
  });
});
