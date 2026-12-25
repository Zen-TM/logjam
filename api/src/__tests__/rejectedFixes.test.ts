// The fixes a recording refused are kept for the person who recorded them: they
// go in with the recording, come back in its owner's export, and reach nobody
// the recording's place is shared with.
//
// Requires `make dev` (Postgres + MiniStack + API on :8080) with AUTH_MODE=fake.
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import {
  packRejectedFixes,
  REJECTED_FIX_BATCHES_MAX,
  REJECTED_FIXES_PER_ACCOUNT,
  REJECTED_FIXES_PER_BATCH,
} from "@logjam/shared";

import prisma from "../services/prisma";
import { API_URL, as, ALICE_SUB, BOB_SUB, SHARED_PLACE_ID } from "./_actors";

const CLIENT = { "x-logjam-client": "mobile/0.1.0-test" } as const;
// A value nothing else in the seed has, to look for in what others are served.
const MARKER = 8271828.5;
const batchOf = (count: number) =>
  packRejectedFixes(
    Array.from({ length: count }, () => ({
      reason: "inaccurate" as const,
      segment: 0,
      lon: 150.4,
      lat: -33.5,
      altitudeM: MARKER,
      accuracyM: 48,
      timestampMs: 1_780_000_000_000,
    })),
  );
const fixes = batchOf(1);

const made: string[] = [];
/** A file row on `sub`'s account; the upload itself is media.test.ts's. */
async function fileOf(sub: string, data: Record<string, unknown> = {}) {
  const { id: ownerId } = await prisma.user.findUniqueOrThrow({
    where: { subject: sub },
  });
  const { id } = await prisma.media.create({
    data: {
      id: randomUUID(),
      ownerId,
      linkedType: "none",
      origin: "track",
      s3KeyDisplay: `test/${randomUUID()}`,
      mediaType: "application/gpx+xml",
      filename: "t.gpx",
      fileSizeBytes: 0n,
      ...data,
    },
  });
  made.push(id);
  return id;
}
afterAll(() => prisma.media.deleteMany({ where: { id: { in: made } } }));

const send = (sub: string, id: string, batch: number | string, body: object) =>
  request(API_URL)
    .put(`/media/${id}/rejected-fixes/${batch}`)
    .set(as(sub))
    .set(CLIENT)
    .send(body);
const stored = (mediaId: string) =>
  prisma.trackRejectedFixes.findMany({ where: { mediaId } });

describe("PUT /media/:id/rejected-fixes/:batch", () => {
  // Mutation: create instead of upsert, and the retry is a 500.
  it("keeps a batch once however often it is sent, and exports it", async () => {
    const id = await fileOf(ALICE_SUB);
    expect((await send(ALICE_SUB, id, 0, { fixes })).status).toBe(204);
    expect((await send(ALICE_SUB, id, 0, { fixes })).status).toBe(204);
    const res = await request(API_URL)
      .get("/users/me/export")
      .set(as(ALICE_SUB));
    expect(
      res.body.trackRejectedFixes.filter(
        (row: { mediaId: string }) => row.mediaId === id,
      ),
    ).toEqual([{ mediaId: id, batch: 0, count: 1, fixes }]);
  });

  // Mutation: drop `ownerId` or `origin` from the lookup.
  it("answers 404 for another account's recording, a missing one and an import", async () => {
    const alices = await fileOf(ALICE_SUB);
    const imported = await fileOf(BOB_SUB, { origin: "import" });
    for (const id of [alices, randomUUID(), imported]) {
      expect((await send(BOB_SUB, id, 0, { fixes })).status).toBe(404);
      expect(await stored(id)).toEqual([]);
    }
  });

  // Mutation: drop the range, length or parse check from the route.
  it("refuses a batch out of range, too long or malformed", async () => {
    const id = await fileOf(ALICE_SUB);
    for (const batch of [-1, 0.5, "x", REJECTED_FIX_BATCHES_MAX]) {
      const res = await send(ALICE_SUB, id, batch, { fixes });
      expect(res.status, String(batch)).toBe(400);
    }
    const long = batchOf(REJECTED_FIXES_PER_BATCH + 1);
    expect((await send(ALICE_SUB, id, 0, { fixes: long })).status).toBe(413);
    expect((await send(ALICE_SUB, id, 0, { fixes: batchOf(0) })).status).toBe(
      400,
    );
    expect(await stored(id)).toEqual([]);
  });

  // Mutation: drop the owner filter from the export's section
  // (lib/dataExport.ts), or have GET /places/:id include the relation and
  // `toMediaItem` return it.
  it("shows them to nobody the recording's place is shared with", async () => {
    const id = await fileOf(ALICE_SUB, {
      linkedType: "place",
      linkedId: SHARED_PLACE_ID,
    });
    await send(ALICE_SUB, id, 0, { fixes });
    expect(await stored(id)).toHaveLength(1);
    const bobGets = async (path: string) => {
      const res = await request(API_URL).get(path).set(as(BOB_SUB)).set(CLIENT);
      expect(res.status, path).toBe(200);
      return res.body;
    };
    const place = JSON.stringify(await bobGets(`/places/${SHARED_PLACE_ID}`));
    let delta = "";
    for (let cursor = "", more = true; more; ) {
      const page = await bobGets(
        `/sync/delta?cursor=${encodeURIComponent(cursor)}`,
      );
      delta += JSON.stringify(page.changes);
      cursor = page.cursor;
      more = page.hasMore;
    }
    // The premise: Bob is served the recording itself, both ways.
    expect(place).toContain(id);
    expect(delta).toContain(id);
    const served = [
      place,
      delta,
      JSON.stringify(await bobGets("/users/me/export")),
    ];
    for (const body of served) expect(body).not.toContain(String(MARKER));
  });

  // Mutation: order the cap's sum by created_at ascending, or drop its owner.
  it("drops the oldest recordings' over the account's cap, and nobody else's", async () => {
    const old = await fileOf(ALICE_SUB, { createdAt: new Date("2020-01-01") });
    const recent = await fileOf(ALICE_SUB);
    const bobs = await fileOf(BOB_SUB, { createdAt: new Date("2019-01-01") });
    await send(ALICE_SUB, old, 0, { fixes });
    await send(BOB_SUB, bobs, 0, { fixes });
    // Stands in for a full account; the count is all the cap reads.
    await prisma.trackRejectedFixes.create({
      data: {
        mediaId: recent,
        batch: 0,
        count: REJECTED_FIXES_PER_ACCOUNT - 1,
        fixes,
      },
    });
    expect((await send(ALICE_SUB, recent, 1, { fixes })).status).toBe(204);
    expect(await stored(old)).toEqual([]);
    expect(await stored(recent)).toHaveLength(2);
    expect(await stored(bobs)).toHaveLength(1);
  });

  // Mutation: make the relation's onDelete anything but Cascade.
  it("goes when the recording goes", async () => {
    const id = await fileOf(ALICE_SUB);
    await send(ALICE_SUB, id, 0, { fixes });
    const res = await request(API_URL)
      .delete(`/media/${id}`)
      .set(as(ALICE_SUB))
      .set(CLIENT);
    expect(res.status).toBe(204);
    expect(await stored(id)).toEqual([]);
  });
});
