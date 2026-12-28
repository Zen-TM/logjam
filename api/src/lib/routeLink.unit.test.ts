// The linking rule: a place holds up to MAX_ROUTES_PER_PLACE routes, linking
// one moves no other, and a route that leaves a place is tombstoned for the
// place's sharees (the leg with no delete behind it, so nothing else would
// catch it).
import { describe, expect, it, vi } from "vitest";
import { MAX_ROUTES_PER_PLACE } from "@logjam/shared";

vi.mock("../services/prisma", () => ({ default: {} }));

import { applyRoutePlaceLink } from "./routeLink";

/** Minimal in-memory stand-in for the Prisma transaction client. */
function makeTx(opts: {
  /** placeId → how many routes it already holds. */
  held?: Record<string, number>;
  /** placeId → sharee user ids. */
  sharees?: Record<string, string[]>;
}) {
  const updates: { id: string; placeId: string | null }[] = [];
  const tombstones: { userId: string; entityType: string; entityId: string }[] =
    [];

  const tx = {
    placeShare: {
      findMany: async ({ where }: { where: { placeId: string } }) =>
        (opts.sharees?.[where.placeId] ?? []).map((sharedWithId) => ({
          sharedWithId,
        })),
    },
    route: {
      count: async ({ where }: { where: { placeId: string } }) =>
        opts.held?.[where.placeId] ?? 0,
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: { placeId: string | null };
      }) => {
        updates.push({ id: where.id, placeId: data.placeId });
        return { id: where.id };
      },
    },
    syncTombstone: {
      createMany: async ({ data }: { data: typeof tombstones }) => {
        tombstones.push(...data);
        return { count: data.length };
      },
    },
  };
  return { tx: tx as never, updates, tombstones };
}

describe("applyRoutePlaceLink", () => {
  it("is a no-op when the place is unchanged, full or not", async () => {
    const { tx, updates, tombstones } = makeTx({
      held: { c1: MAX_ROUTES_PER_PLACE },
    });
    await applyRoutePlaceLink(tx, {
      routeId: "r1",
      placeId: "c1",
      currentPlaceId: "c1",
    });
    expect(updates).toEqual([]);
    expect(tombstones).toEqual([]);
  });

  // Mutation: move the place's other routes off before linking, and a second
  // update appears.
  it("links beside the routes already there, moving none of them", async () => {
    const { tx, updates, tombstones } = makeTx({
      held: { c1: MAX_ROUTES_PER_PLACE - 1 },
      sharees: { c1: ["bob"] },
    });
    await applyRoutePlaceLink(tx, {
      routeId: "r-new",
      placeId: "c1",
      currentPlaceId: null,
    });
    expect(updates).toEqual([{ id: "r-new", placeId: "c1" }]);
    expect(tombstones).toEqual([]);
  });

  // Mutation: compare with `>` instead of `>=`, and one route too many lands.
  it("refuses a route past the cap, before writing anything", async () => {
    const { tx, updates, tombstones } = makeTx({
      held: { c2: MAX_ROUTES_PER_PLACE },
      sharees: { c1: ["bob"] },
    });
    await expect(
      applyRoutePlaceLink(tx, {
        routeId: "r1",
        placeId: "c2",
        currentPlaceId: "c1",
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(updates).toEqual([]);
    expect(tombstones).toEqual([]);
  });

  it("revokes from the OLD place's sharees when a route moves between places", async () => {
    const { tx, updates, tombstones } = makeTx({
      sharees: { c1: ["bob"], c2: ["carol"] },
    });
    await applyRoutePlaceLink(tx, {
      routeId: "r1",
      placeId: "c2",
      currentPlaceId: "c1",
    });
    // bob loses it (route left c1); carol gains it via the normal delta pull,
    // which needs no tombstone.
    expect(tombstones).toEqual([
      { userId: "bob", entityType: "route", entityId: "r1" },
    ]);
    expect(updates).toEqual([{ id: "r1", placeId: "c2" }]);
  });

  it("revokes from sharees on a plain unlink", async () => {
    const { tx, updates, tombstones } = makeTx({ sharees: { c1: ["bob"] } });
    await applyRoutePlaceLink(tx, {
      routeId: "r1",
      placeId: null,
      currentPlaceId: "c1",
    });
    expect(tombstones).toEqual([
      { userId: "bob", entityType: "route", entityId: "r1" },
    ]);
    expect(updates).toEqual([{ id: "r1", placeId: null }]);
  });
});
