import { afterEach, beforeEach, describe, expect, inject, it } from "vitest";
import request from "supertest";
import prisma from "../services/prisma";
import {
  API_URL,
  ALICE_ID,
  ALICE_SUB,
  BOB_ID,
  BOB_SHARED_PLACE_ID,
  BOB_SHARED_ROUTE_ID,
  BOB_SHARED_TOPO_JOB_ID,
  BOB_SUB,
  CAROL_ID,
  CAROL_PLAN_ID,
  CAROL_SUB,
  NONEXISTENT_ID,
  SEED_PLAN_ID,
  SHARED_PLACE_ID,
  as,
} from "./_actors";
import {
  restoreSeeded,
  seededDrift,
  sweepToBaseline,
  takeSnapshot,
} from "./_seedBaseline";

// A block between two people, held against every way one of them sees the
// other's data. The seed gives alice and bob a view of each other through
// every path at once: friends, places shared both ways, a route and a topo
// job bob shares with alice, a file bob sent her, a plan they are both in,
// both on the leaderboard, notifications from bob. `sees()` reads all of them
// for one person, so each test is a before-and-after on the same reads: the
// "before" proves the read can see something, so an "after" of nothing means
// the block cut it and not that the read was blind.
//
// Each test starts from the seed (the file's own sweep only runs at the end,
// and a block is not undone by unblocking).
//
// Mutation that turns each red is named at its test. Requires `make dev`.

const CLIENT = { "x-logjam-client": "mobile/0.1.0-test" } as const;
const get = (sub: string, path: string) =>
  request(API_URL).get(path).set(as(sub));

async function restoreSeed() {
  const base = inject("seedBaseline");
  await sweepToBaseline(base);
  await restoreSeeded(base, seededDrift(base, await takeSnapshot()));
}

const block = (sub: string, userId: string) =>
  request(API_URL).post("/blocks").set(as(sub)).send({ userId });

type Sees = Record<string, boolean>;

/** What `sub` can see of `otherId`'s data, by path. */
async function sees(
  sub: string,
  otherId: string,
  what: {
    place: string;
    route?: string;
    job?: string;
    username: string;
    file?: boolean;
  },
): Promise<Sees> {
  const [shared, place, friends, board, plan, inbox, notes, search, delta] =
    await Promise.all([
      get(sub, "/places/shared"),
      get(sub, `/places/${what.place}`),
      get(sub, "/friends"),
      get(sub, "/friends/leaderboard"),
      get(sub, `/plans/${SEED_PLAN_ID}`),
      get(sub, "/file-sends/inbox"),
      get(sub, "/notifications"),
      get(sub, `/friends/search?q=${what.username}`),
      get(sub, "/sync/delta?cursor=").set(CLIENT),
    ]);
  const route = what.route ? await get(sub, `/routes/${what.route}`) : null;
  const jobs = what.job ? await get(sub, "/topo-jobs") : null;
  return {
    sharedPlaceList: shared.body.some(
      (p: { id: string }) => p.id === what.place,
    ),
    placeRead: place.status === 200,
    routeRead: route?.status === 200,
    topoJobList: !!jobs?.body.some((j: { id: string }) => j.id === what.job),
    friendList: friends.body.some((f: { id: string }) => f.id === otherId),
    leaderboard: (board.body.entries ?? []).some(
      (e: { userId: string }) => e.userId === otherId,
    ),
    planMember:
      plan.status === 200 &&
      plan.body.members.some(
        (m: { user: { id: string } }) => m.user.id === otherId,
      ),
    // Pending only: a send already accepted is the recipient's own copy.
    pendingFile: inbox.body.some(
      (f: { sentBy: { id: string }; status: string }) =>
        f.sentBy.id === otherId && f.status === "pending",
    ),
    notifications: notes.body.some((n: { payload: Record<string, unknown> }) =>
      Object.values(n.payload).includes(otherId),
    ),
    search: search.body.some((u: { id: string }) => u.id === otherId),
    syncPlace: delta.body.changes.places.some(
      (p: { id: string }) => p.id === what.place,
    ),
    syncFriendship: delta.body.changes.friendships.some(
      (f: { counterpart: { id: string } }) => f.counterpart.id === otherId,
    ),
  };
}

const ALICE_VIEW_OF_BOB = {
  place: BOB_SHARED_PLACE_ID,
  route: BOB_SHARED_ROUTE_ID,
  job: BOB_SHARED_TOPO_JOB_ID,
  username: "bob",
};
const BOB_VIEW_OF_ALICE = { place: SHARED_PLACE_ID, username: "alice" };

/** Notifications at rest, not through the read that hides stale ones. */
async function notifiedAbout(holder: string, other: string): Promise<number> {
  const rows = await prisma.notification.findMany({
    where: { userId: holder },
    select: { payload: true },
  });
  return rows.filter((row) =>
    Object.values(row.payload as Record<string, unknown>).includes(other),
  ).length;
}

const NOTHING = (seen: Sees) =>
  Object.fromEntries(Object.keys(seen).map((key) => [key, false]));

beforeEach(restoreSeed, 60_000);
afterEach(restoreSeed, 60_000);

describe("the seed, before any block", () => {
  it("has notifications that name each other", async () => {
    expect(await notifiedAbout(ALICE_ID, BOB_ID)).toBeGreaterThan(0);
  });

  // The control for everything below: if a read here sees nothing, a later
  // "sees nothing" proves nothing. Mutation: change a read in `sees` to a path
  // that 404s and this goes red.
  it("shows alice what bob shares and bob what alice shares, on every path", async () => {
    const aliceSees = await sees(ALICE_SUB, BOB_ID, ALICE_VIEW_OF_BOB);
    expect(aliceSees).toMatchObject({
      sharedPlaceList: true,
      placeRead: true,
      routeRead: true,
      topoJobList: true,
      friendList: true,
      leaderboard: true,
      planMember: true,
      pendingFile: true,
      notifications: true,
      search: true,
      syncPlace: true,
      syncFriendship: true,
    });
    const bobSees = await sees(BOB_SUB, ALICE_ID, BOB_VIEW_OF_ALICE);
    expect(bobSees).toMatchObject({
      sharedPlaceList: true,
      placeRead: true,
      friendList: true,
      leaderboard: true,
      planMember: true,
      syncPlace: true,
      syncFriendship: true,
    });
  });
});

describe("POST /blocks", () => {
  // Mutations that turn each red: skip `severPair` (every share and the
  // friendship stay); skip the `revokeAllSharesBetween` call inside it (the
  // route, the job and the pending file stay); skip the notification purge in
  // routes/blocks.ts (notifications stays); skip `severPlansBetween`
  // (planMember stays); drop the block from `blockedIdsEitherWay` in
  // GET /friends/search (search stays).
  it("cuts every path, for the blocker and for the blocked, in both directions", async () => {
    // A row only the generic purge reaches: no share or plan membership is
    // dropped for it. (Mutation: delete the purge in routes/blocks.ts.)
    await prisma.notification.create({
      data: {
        userId: ALICE_ID,
        type: "plan_member_joined",
        payload: { planId: CAROL_PLAN_ID, memberId: BOB_ID },
      },
    });
    const res = await block(ALICE_SUB, BOB_ID);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ id: BOB_ID, username: "bob" });

    const aliceSees = await sees(ALICE_SUB, BOB_ID, ALICE_VIEW_OF_BOB);
    expect(aliceSees).toEqual(NOTHING(aliceSees));
    const bobSees = await sees(BOB_SUB, ALICE_ID, BOB_VIEW_OF_ALICE);
    expect(bobSees).toEqual(NOTHING(bobSees));
    expect(await notifiedAbout(ALICE_ID, BOB_ID)).toBe(0);
    expect(await notifiedAbout(BOB_ID, ALICE_ID)).toBe(0);
    // The seeded rows themselves are gone, not merely hidden.
    expect(
      await prisma.placeShare.count({ where: { sharedById: BOB_ID } }),
    ).toBe(0);
    expect(
      await prisma.placeShare.count({ where: { sharedById: ALICE_ID } }),
    ).toBe(0);
    expect(
      await prisma.share.count({
        where: { OR: [{ sharedById: BOB_ID, sharedWithId: ALICE_ID }] },
      }),
    ).toBe(0);
    expect(
      await prisma.fileSendRecipient.count({
        where: { userId: ALICE_ID, status: "pending" },
      }),
    ).toBe(0);
  });

  // Mutation: write the tombstones for the shares but not for the friendship
  // (lib/severPair.ts): the phone keeps the friend row.
  it("tells both phones to forget what went", async () => {
    await block(ALICE_SUB, BOB_ID);
    const pull = async (sub: string) => {
      const res = await get(sub, "/sync/delta?cursor=").set(CLIENT);
      return res.body.tombstones as { type: string; id: string }[];
    };
    const alice = await pull(ALICE_SUB);
    expect(alice.map((t) => t.id)).toEqual(
      expect.arrayContaining([BOB_SHARED_PLACE_ID, BOB_SHARED_ROUTE_ID]),
    );
    const bob = await pull(BOB_SUB);
    expect(bob.map((t) => t.id)).toContain(SHARED_PLACE_ID);
  });

  // Mutation: drop both the `blockedWithAny` read in requestOrAccept and the
  // `refuseIfBlocked` call in its create transaction (routes/friends.ts; each
  // alone leaves the other holding), or send the refusal as a distinct status.
  it("refuses a friend request either way, as it refuses a person who does not exist", async () => {
    await block(ALICE_SUB, BOB_ID);
    const unknown = await request(API_URL)
      .post("/friends/request")
      .set(as(ALICE_SUB))
      .send({ addresseeId: NONEXISTENT_ID });
    for (const [sub, addresseeId] of [
      [ALICE_SUB, BOB_ID],
      [BOB_SUB, ALICE_ID],
    ]) {
      const res = await request(API_URL)
        .post("/friends/request")
        .set(as(sub))
        .send({ addresseeId });
      expect(res.status).toBe(unknown.status);
      expect(res.body.error).toBe(unknown.body.error);
    }
    expect(
      await prisma.friendship.count({
        where: {
          OR: [
            { requesterId: ALICE_ID, addresseeId: BOB_ID },
            { requesterId: BOB_ID, addresseeId: ALICE_ID },
          ],
        },
      }),
    ).toBe(0);
  });

  // Mutation: drop the `blockedWithAny` read in resolveInvite
  // (routes/friendInvites.ts): the link spends and the pair are friends again.
  it("refuses a friend invite link either way, as a link that never existed", async () => {
    await block(ALICE_SUB, BOB_ID);
    const made = await request(API_URL)
      .post("/friends/invites")
      .set(as(BOB_SUB));
    expect(made.status).toBe(201);
    for (const path of [
      "/friends/invites/preview",
      "/friends/invites/redeem",
    ]) {
      const res = await request(API_URL)
        .post(path)
        .set(as(ALICE_SUB))
        .send({ token: made.body.token });
      expect(res.status, path).toBe(404);
    }
    expect(
      await prisma.friendship.count({
        where: { requesterId: ALICE_ID, addresseeId: BOB_ID },
      }),
    ).toBe(0);
  });

  // Mutation: drop the `refuseIfBlocked` call from the accept transaction in
  // routes/friends.ts. carol's pending request to alice is accepted despite
  // the block that landed after it.
  it("ends a friend request that was waiting", async () => {
    await block(ALICE_SUB, CAROL_ID);
    const res = await request(API_URL)
      .get("/friends/requests")
      .set(as(ALICE_SUB));
    expect(
      res.body.some(
        (r: { requester: { id: string } }) => r.requester.id === CAROL_ID,
      ),
    ).toBe(false);
  });

  // Mutation: delete the `friendship.findFirst` in routes/blocks.ts (the pair
  // then keep their row, and only shares go).
  it("takes the friendship from a pair who were never friends", async () => {
    const res = await block(CAROL_SUB, ALICE_ID);
    expect(res.status).toBe(201);
    expect(
      await prisma.friendship.count({
        where: { requesterId: CAROL_ID, addresseeId: ALICE_ID },
      }),
    ).toBe(0);
  });

  it("is a 200 when they were already blocked, and takes back what was shared since", async () => {
    await block(ALICE_SUB, BOB_ID);
    await prisma.placeShare.create({
      data: {
        placeId: SHARED_PLACE_ID,
        sharedById: ALICE_ID,
        sharedWithId: BOB_ID,
      },
    });
    const again = await block(ALICE_SUB, BOB_ID);
    expect(again.status).toBe(200);
    expect(
      await prisma.placeShare.count({ where: { sharedWithId: BOB_ID } }),
    ).toBe(0);
  });

  it("answers an unknown person as a 404 and yourself as a 400", async () => {
    expect((await block(ALICE_SUB, NONEXISTENT_ID)).status).toBe(404);
    expect((await block(ALICE_SUB, ALICE_ID)).status).toBe(400);
    expect(
      (await request(API_URL).post("/blocks").set(as(ALICE_SUB)).send({}))
        .status,
    ).toBe(400);
  });
});

describe("plans", () => {
  const members = async () =>
    (
      await prisma.tripPlanMember.findMany({
        where: { planId: SEED_PLAN_ID },
        select: { userId: true, status: true },
      })
    ).map((m) => `${m.userId}:${m.status}`);

  // Mutation: invert the `blocker.role === "leader"` choice in
  // lib/blockPlans.ts: the member would try to remove their leader.
  it("removes the blocked person when the blocker leads the plan", async () => {
    await block(ALICE_SUB, BOB_ID);
    const rows = await members();
    expect(rows).toContain(`${ALICE_ID}:active`);
    expect(rows).not.toContain(`${BOB_ID}:active`);
    // bob is told as a leader's removal tells him, without a word of the block.
    const notes = await prisma.notification.findMany({
      where: { userId: BOB_ID, type: "plan_access_ended" },
    });
    expect(notes).toHaveLength(1);
    expect(notes[0].payload).toMatchObject({ reason: "removed" });
  });

  it("takes the blocker out when they are only a member", async () => {
    const told = () =>
      prisma.notification.count({
        where: { userId: ALICE_ID, type: "plan_access_ended" },
      });
    const toldBefore = await told();
    await block(BOB_SUB, ALICE_ID);
    const rows = await members();
    expect(rows).toContain(`${ALICE_ID}:active`);
    expect(rows).not.toContain(`${BOB_ID}:active`);
    // The leader who stays is not told anyone left by a block.
    expect(await told()).toBe(toldBefore);
  });

  it("drops a pending request to a plan the blocker is in", async () => {
    await block(BOB_SUB, CAROL_ID);
    expect(await members()).not.toContain(`${CAROL_ID}:requested`);
  });

  // Mutation: drop the `blockedWithAny` read in POST /plans/:planId/members.
  it("will not invite the blocked person to a plan afterwards", async () => {
    await block(ALICE_SUB, BOB_ID);
    const res = await request(API_URL)
      .post(`/plans/${SEED_PLAN_ID}/members`)
      .set(as(ALICE_SUB))
      .send({ username: "bob" });
    expect(res.status).toBe(404);
  });

  // Mutation: drop `refuseBlockedJoiner` from `joinInvited`
  // (routes/planMembers.ts): a block laid after an invite does not stop the
  // join.
  it("will not let someone invited before the block join a plan the blocker is in", async () => {
    await prisma.tripPlanMember.deleteMany({
      where: { planId: SEED_PLAN_ID, userId: CAROL_ID },
    });
    await prisma.tripPlanMember.create({
      data: {
        planId: SEED_PLAN_ID,
        userId: CAROL_ID,
        role: "member",
        status: "invited",
        invitedById: ALICE_ID,
      },
    });
    await prisma.userBlock.create({
      data: { blockerId: BOB_ID, blockedId: CAROL_ID },
    });
    const res = await request(API_URL)
      .post(`/plans/${SEED_PLAN_ID}/join`)
      .set(as(CAROL_SUB));
    expect(res.status).toBe(404);
    expect(await members()).not.toContain(`${CAROL_ID}:active`);
  });

  // Mutation: drop `refuseBlockedJoiner` from the approve route: carol asked
  // before bob blocked her, and a leader's yes would put her in with him.
  it("will not let a leader approve a request from someone a member has blocked", async () => {
    await prisma.userBlock.create({
      data: { blockerId: BOB_ID, blockedId: CAROL_ID },
    });
    const res = await request(API_URL)
      .post(`/plans/${SEED_PLAN_ID}/members/${CAROL_ID}/approve`)
      .set(as(ALICE_SUB));
    expect(res.status).toBe(404);
    expect(await members()).not.toContain(`${CAROL_ID}:active`);
  });
});

describe("GET /blocks and DELETE /blocks/:userId", () => {
  it("lists only the people the caller blocked, never who blocked them", async () => {
    await block(ALICE_SUB, BOB_ID);
    const mine = await get(ALICE_SUB, "/blocks");
    expect(mine.status).toBe(200);
    expect(mine.body).toHaveLength(1);
    expect(Object.keys(mine.body[0]).sort()).toEqual([
      "blockedAt",
      "id",
      "username",
    ]);
    expect(mine.body[0]).toMatchObject({ id: BOB_ID, username: "bob" });
    expect((await get(BOB_SUB, "/blocks")).body).toEqual([]);
  });

  // Mutation: have unblock recreate the friendship, or leave the row in place.
  it("unblocking removes only the block and restores nothing", async () => {
    await block(ALICE_SUB, BOB_ID);
    const res = await request(API_URL)
      .delete(`/blocks/${BOB_ID}`)
      .set(as(ALICE_SUB));
    expect(res.status).toBe(204);
    expect((await get(ALICE_SUB, "/blocks")).body).toEqual([]);

    const aliceSees = await sees(ALICE_SUB, BOB_ID, {
      ...ALICE_VIEW_OF_BOB,
      username: "bob",
    });
    expect(aliceSees).toMatchObject({
      sharedPlaceList: false,
      placeRead: false,
      friendList: false,
      leaderboard: false,
      planMember: false,
      pendingFile: false,
    });
    // bob is findable again, and a request now goes through.
    expect(aliceSees.search).toBe(true);
    const asked = await request(API_URL)
      .post("/friends/request")
      .set(as(ALICE_SUB))
      .send({ addresseeId: BOB_ID });
    expect(asked.status).toBe(201);
  });

  it("answers a person who was not blocked as a 404", async () => {
    const res = await request(API_URL)
      .delete(`/blocks/${BOB_ID}`)
      .set(as(ALICE_SUB));
    expect(res.status).toBe(404);
  });

  it("only ever removes the caller's own block", async () => {
    await block(ALICE_SUB, BOB_ID);
    const res = await request(API_URL)
      .delete(`/blocks/${ALICE_ID}`)
      .set(as(BOB_SUB));
    expect(res.status).toBe(404);
    expect(await prisma.userBlock.count()).toBe(1);
  });
});
