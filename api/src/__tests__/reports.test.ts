import { afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import { randomUUID } from "node:crypto";
import prisma from "../services/prisma";
import {
  API_URL,
  ALICE_ID,
  ALICE_SUB,
  BOB_ID,
  BOB_MARKER_PLACE_ID,
  BOB_SHARED_PLACE_ID,
  BOB_SHARED_ROUTE_ID,
  BOB_SHARED_TOPO_JOB_ID,
  BOB_SUB,
  CAROL_ID,
  CAROL_SUB,
  NONEXISTENT_ID,
  PLAN_PLACE_ID,
  SEED_PLAN_ID,
  SHARED_PLACE_ID,
  as,
} from "./_actors";

// POST /reports: a person reports another, optionally pointing at one thing
// they shared. The report is an email, so a good one ends 204 where the
// environment has SMTP and a recipient (SUPPORT_EMAIL), and 503 where it has
// not (a dev slot): both mean every check passed. What the email holds is
// reports.unit.test.ts and reportEmail.unit.test.ts. Requires `make dev`.
//
// The point of this file is the 404s: a report is no way to learn that an id
// exists, or to see that a thing is there, so a hidden item, one that is not
// the reported person's, and one that is missing all answer alike.

const report = (sub: string, body: object) =>
  request(API_URL).post("/reports").set(as(sub)).send(body);

/** Past every check; whether the email went depends on the environment. */
function expectPassed(res: { status: number }) {
  expect([204, 503]).toContain(res.status);
}

// Rows the photo tests make, removed after: the file has no seed restore.
const made: string[] = [];
afterAll(async () => {
  await prisma.media.deleteMany({ where: { id: { in: made } } });
});

/** A photo row with the made-up fields every case here shares. */
async function photo(data: {
  ownerId?: string;
  planId?: string;
  addedById?: string;
  linkedType: string;
  linkedId: string;
  origin?: string;
}) {
  const row = await prisma.media.create({
    data: {
      ...data,
      s3KeyDisplay: `media/${randomUUID()}.jpg`,
      mediaType: "image",
      filename: "made-up.jpg",
      fileSizeBytes: 10n,
    },
  });
  made.push(row.id);
  return row;
}

describe("POST /reports", () => {
  // Mutation: drop `requireReportableItem` from routes/reports.ts: every 404
  // below becomes a pass.
  describe("an item the reporter can see", () => {
    it.each([
      ["a place shared with them", "place", BOB_SHARED_PLACE_ID],
      ["a route shared with them", "route", BOB_SHARED_ROUTE_ID],
      ["a topo job shared with them", "topoJob", BOB_SHARED_TOPO_JOB_ID],
      ["a plan they are both in", "plan", SEED_PLAN_ID],
    ])("accepts %s", async (_label, type, id) => {
      expectPassed(
        await report(ALICE_SUB, { userId: BOB_ID, item: { type, id } }),
      );
    });

    it("accepts a photo on a place shared with them", async () => {
      const row = await photo({
        ownerId: BOB_ID,
        linkedType: "place",
        linkedId: BOB_SHARED_PLACE_ID,
      });
      expectPassed(
        await report(ALICE_SUB, {
          userId: BOB_ID,
          item: { type: "photo", id: row.id },
        }),
      );
      // carol is not shared the place, so the photo is nobody's to carol.
      expect(
        (
          await report(CAROL_SUB, {
            userId: BOB_ID,
            item: { type: "photo", id: row.id },
          })
        ).status,
      ).toBe(404);
    });

    // Mutation: make the `photo` case of lib/reportItem.ts return false for a
    // plan's photo (drop its last `return`). bob reports alice here, not the
    // other way round, so alice's report limiter, which the file spends in
    // full above, is not drawn on.
    it("accepts a plan's photo, reported by an active member against whoever added it", async () => {
      const row = await photo({
        planId: SEED_PLAN_ID,
        addedById: ALICE_ID,
        linkedType: "place",
        linkedId: PLAN_PLACE_ID,
      });
      expectPassed(
        await report(BOB_SUB, {
          userId: ALICE_ID,
          item: { type: "photo", id: row.id },
        }),
      );
    });

    it("accepts a report with no item, and with a note", async () => {
      expectPassed(await report(ALICE_SUB, { userId: BOB_ID }));
      expectPassed(
        await report(ALICE_SUB, { userId: BOB_ID, note: "  Rude to me.  " }),
      );
    });
  });

  // One request each: the limiter allows ten an hour per person and the seed
  // has three people, so this file is written to fit it (the limiter itself is
  // held by reports.unit.test.ts).
  describe("an item the reporter cannot see, or that is not the reported person's", () => {
    it.each([
      [
        "a place bob has shared with no one",
        "place",
        BOB_MARKER_PLACE_ID,
        ALICE_SUB,
        BOB_ID,
      ],
      ["a place only alice has", "place", SHARED_PLACE_ID, ALICE_SUB, BOB_ID],
      [
        "a place bob shared, reported as carol's",
        "place",
        BOB_SHARED_PLACE_ID,
        ALICE_SUB,
        CAROL_ID,
      ],
      [
        "a place shared with alice, as carol",
        "place",
        BOB_SHARED_PLACE_ID,
        CAROL_SUB,
        BOB_ID,
      ],
      [
        "a route shared with alice, as carol",
        "route",
        BOB_SHARED_ROUTE_ID,
        CAROL_SUB,
        BOB_ID,
      ],
      [
        "a topo job shared with alice, as carol",
        "topoJob",
        BOB_SHARED_TOPO_JOB_ID,
        CAROL_SUB,
        BOB_ID,
      ],
      [
        "a plan carol only asked to join",
        "plan",
        SEED_PLAN_ID,
        CAROL_SUB,
        BOB_ID,
      ],
      [
        "a photo that does not exist",
        "photo",
        NONEXISTENT_ID,
        CAROL_SUB,
        BOB_ID,
      ],
    ])(
      "answers %s with the 404 a missing place gets",
      async (_label, type, id, sub, userId) => {
        const res = await report(sub, { userId, item: { type, id } });
        expect(res.status).toBe(404);
        expect(res.body.error).toBe("Couldn't find that to report.");
      },
    );
  });

  // Each is a photo the reporter might otherwise read. Mutations (each in the
  // `photo` case of lib/reportItem.ts): drop `media.origin !== null` (a
  // standalone file reports as a photo); drop `activeIn(media.planId,
  // reporterId)` (carol, only asking to join, reports a plan's photo); drop
  // `media.addedById === reportedId` (bob reports alice for bob's own photo).
  describe("a photo that is not the reported person's to be seen", () => {
    it("answers a standalone file as a missing photo", async () => {
      const row = await photo({
        ownerId: ALICE_ID,
        linkedType: "place",
        linkedId: SHARED_PLACE_ID,
        origin: "import",
      });
      const res = await report(BOB_SUB, {
        userId: ALICE_ID,
        item: { type: "photo", id: row.id },
      });
      expect(res.status).toBe(404);
      expect(res.body.error).toBe("Couldn't find that to report.");
    });

    it("answers a plan's photo as missing to someone who is not active in the plan", async () => {
      const row = await photo({
        planId: SEED_PLAN_ID,
        addedById: BOB_ID,
        linkedType: "place",
        linkedId: PLAN_PLACE_ID,
      });
      // carol asked to join the plan and is not in it.
      const res = await report(CAROL_SUB, {
        userId: BOB_ID,
        item: { type: "photo", id: row.id },
      });
      expect(res.status).toBe(404);
      expect(res.body.error).toBe("Couldn't find that to report.");
    });

    it("answers a plan's photo as missing when someone else added it", async () => {
      const row = await photo({
        planId: SEED_PLAN_ID,
        addedById: BOB_ID,
        linkedType: "place",
        linkedId: PLAN_PLACE_ID,
      });
      // alice is in the plan, but bob added it: reporting alice for it is 404.
      const res = await report(BOB_SUB, {
        userId: ALICE_ID,
        item: { type: "photo", id: row.id },
      });
      expect(res.status).toBe(404);
      expect(res.body.error).toBe("Couldn't find that to report.");
    });
  });

  it("answers a person who does not exist with a 404", async () => {
    expect((await report(CAROL_SUB, { userId: NONEXISTENT_ID })).status).toBe(
      404,
    );
  });

  it("refuses a report of yourself, a malformed one and a note that is too long", async () => {
    expect((await report(BOB_SUB, { userId: BOB_ID })).status).toBe(400);
    expect((await report(BOB_SUB, {})).status).toBe(400);
    expect(
      (
        await report(BOB_SUB, {
          userId: ALICE_ID,
          item: { type: "tripLog", id: "x" },
        })
      ).status,
    ).toBe(400);
    expect(
      (await report(BOB_SUB, { userId: ALICE_ID, note: "x".repeat(1001) }))
        .status,
    ).toBe(413);
  });
});
