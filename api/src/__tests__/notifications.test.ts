import { describe, it, expect, afterAll, vi } from "vitest";
import request from "supertest";
import { randomUUID } from "node:crypto";
import prisma from "../services/prisma";
import { sendPushToUser } from "../services/push";
import { retract, send } from "../scripts/announce";
import {
  ALICE_ID,
  as,
  BOB_ID,
  NONEXISTENT_ID,
  CANYON_TYPE_ID,
} from "./_actors";

// The announce script runs in this process; its pushes would reach the
// seeded device tokens.
vi.mock("../services/push", () => ({ sendPushToUser: vi.fn() }));

// Requires `make dev` running with AUTH_MODE=fake (requests = seeded alice).
// Each test creates its own notification rows directly via Prisma (the API
// has no "create notification" endpoint — notifications are emitted as a
// side effect of other routes) and tears them down afterwards, so the
// baseline seed notifications (if any) are left intact.
const API_URL = process.env.API_URL ?? "http://localhost:8080";
const AUTH = { Authorization: "Bearer fake-token" } as const;

describe("GET /notifications (fake auth = alice)", () => {
  it("drops a place_shared notification whose referenced place no longer exists", async () => {
    const notification = await prisma.notification.create({
      data: {
        userId: ALICE_ID,
        type: "place_shared",
        payload: { placeId: NONEXISTENT_ID, sharedById: BOB_ID },
        read: false,
      },
    });
    try {
      const res = await request(API_URL).get("/notifications").set(AUTH);
      expect(res.status).toBe(200);
      expect(
        res.body.some((n: { id: string }) => n.id === notification.id),
      ).toBe(false);
    } finally {
      await prisma.notification.deleteMany({ where: { id: notification.id } });
    }
  });

  it("drops a friend_request notification whose referenced friendship no longer exists", async () => {
    const notification = await prisma.notification.create({
      data: {
        userId: ALICE_ID,
        type: "friend_request",
        payload: { friendshipId: NONEXISTENT_ID },
        read: false,
      },
    });
    try {
      const res = await request(API_URL).get("/notifications").set(AUTH);
      expect(res.status).toBe(200);
      expect(
        res.body.some((n: { id: string }) => n.id === notification.id),
      ).toBe(false);
    } finally {
      await prisma.notification.deleteMany({ where: { id: notification.id } });
    }
  });

  // "Live" means a live SHARE, not merely a live place: bob owns it and
  // shares it, as the notification claims.
  it("resolves placeName and sharedByUsername for a live place_shared notification", async () => {
    const place = await prisma.place.create({
      data: {
        placeTypeId: CANYON_TYPE_ID,
        ownerId: BOB_ID,
        name: "CH-002 notification place",
        latitude: -33.7,
        longitude: 150.3,
      },
    });
    const share = await prisma.placeShare.create({
      data: { placeId: place.id, sharedById: BOB_ID, sharedWithId: ALICE_ID },
    });
    const notification = await prisma.notification.create({
      data: {
        userId: ALICE_ID,
        type: "place_shared",
        payload: { placeId: place.id, sharedById: BOB_ID },
        read: false,
      },
    });
    try {
      const res = await request(API_URL).get("/notifications").set(AUTH);
      expect(res.status).toBe(200);
      const found = res.body.find(
        (n: { id: string }) => n.id === notification.id,
      );
      expect(found).toBeDefined();
      expect(found.payload.placeName).toBe("CH-002 notification place");
      expect(found.payload.sharedByUsername).toBe("bob");

      // The other half of the same rule: revoke the share, leave the place
      // alive, and the name must stop resolving.
      await prisma.placeShare.delete({ where: { id: share.id } });
      const after = await request(API_URL).get("/notifications").set(AUTH);
      expect(after.status).toBe(200);
      expect(
        after.body.some((n: { id: string }) => n.id === notification.id),
      ).toBe(false);
    } finally {
      await prisma.notification.deleteMany({ where: { id: notification.id } });
      await prisma.placeShare.deleteMany({ where: { placeId: place.id } });
      await prisma.place.delete({ where: { id: place.id } });
    }
  });

  // Mutation: have the route rebuild a topo_complete row without the flag,
  // and the owner is never told the vegetation layer was left out (the label
  // is shared/src/notificationLabel.ts).
  it("passes a completed map's vegetationLeftOut flag through", async () => {
    const notification = await prisma.notification.create({
      data: {
        userId: ALICE_ID,
        type: "topo_complete",
        payload: { jobId: "job-left-out", vegetationLeftOut: true },
        read: false,
      },
    });
    try {
      const res = await request(API_URL).get("/notifications").set(AUTH);
      expect(res.status).toBe(200);
      const row = res.body.find(
        (n: { id: string }) => n.id === notification.id,
      );
      expect(row.payload.vegetationLeftOut).toBe(true);
    } finally {
      await prisma.notification.deleteMany({ where: { id: notification.id } });
    }
  });

  it("orders unread notifications before read ones, newest first within each group", async () => {
    const older = await prisma.notification.create({
      data: {
        userId: ALICE_ID,
        type: "topo_complete",
        payload: { jobId: "job-older" },
        read: false,
        createdAt: new Date(Date.now() - 60_000),
      },
    });
    const newer = await prisma.notification.create({
      data: {
        userId: ALICE_ID,
        type: "topo_complete",
        payload: { jobId: "job-newer" },
        read: false,
        createdAt: new Date(),
      },
    });
    const readOne = await prisma.notification.create({
      data: {
        userId: ALICE_ID,
        type: "topo_complete",
        payload: { jobId: "job-read" },
        read: true,
        createdAt: new Date(),
      },
    });
    try {
      const res = await request(API_URL).get("/notifications").set(AUTH);
      expect(res.status).toBe(200);
      const ids = res.body.map((n: { id: string }) => n.id);
      const newerIdx = ids.indexOf(newer.id);
      const olderIdx = ids.indexOf(older.id);
      const readIdx = ids.indexOf(readOne.id);
      expect(newerIdx).toBeGreaterThanOrEqual(0);
      expect(olderIdx).toBeGreaterThan(newerIdx);
      expect(readIdx).toBeGreaterThan(olderIdx);
    } finally {
      await prisma.notification.deleteMany({
        where: { id: { in: [older.id, newer.id, readOne.id] } },
      });
    }
  });
});

// Mutations that turn this red: stop resolving title/body, or keep a row
// whose announcement was deleted (a retracted message would linger, untitled);
// in the script, store more than the id in the payload, or drop retract's
// notification deleteMany or misspell its path key (the unread badge would
// keep counting rows the list no longer shows).
describe("GET /notifications — announcements (fake auth = alice)", () => {
  it("sends one id-only row per user, and retract removes every one", async () => {
    const title = "Made-up integration announcement";
    const where = (id: string) => ({
      type: "announcement",
      payload: { path: ["announcementId"], equals: id },
    });
    const unread = async () =>
      (await request(API_URL).get("/notifications/unread-count").set(AUTH)).body
        .count as number;
    const before = await unread();

    expect(await send(`# ${title}\n\nMade-up *body*.`, true)).toBe(0);
    const announcement = await prisma.announcement.findFirstOrThrow({
      where: { title },
    });
    try {
      const rows = await prisma.notification.findMany({
        where: where(announcement.id),
      });
      expect(rows).toHaveLength(await prisma.user.count());
      const alices = rows.find((n) => n.userId === ALICE_ID)!;
      expect(alices.payload).toEqual({ announcementId: announcement.id });
      expect(await unread()).toBe(before + 1);
      expect(sendPushToUser).toHaveBeenCalledWith(ALICE_ID, {
        type: "announcement",
        announcementId: announcement.id,
      });

      expect(await retract(announcement.id)).toBe(0);
      expect(
        await prisma.notification.count({ where: where(announcement.id) }),
      ).toBe(0);
      expect(await unread()).toBe(before);
    } finally {
      await prisma.notification.deleteMany({ where: where(announcement.id) });
      await prisma.announcement.deleteMany({ where: { id: announcement.id } });
    }
  });

  // Mutation: drop `where` from the findMany in announce.ts's transaction, and
  // a reply to one person reaches everyone.
  it("sends to one named user, and to nobody when there is no such user", async () => {
    const title = "Made-up reply";
    const message = `# ${title}\n\nMade-up body.`;
    expect(await send(message, true, "no-such-user")).toBe(1);
    expect(await prisma.announcement.count({ where: { title } })).toBe(0);

    const { username } = await prisma.user.findUniqueOrThrow({
      where: { id: ALICE_ID },
    });
    expect(await send(message, true, username)).toBe(0);
    const { id } = await prisma.announcement.findFirstOrThrow({
      where: { title },
    });
    try {
      const rows = await prisma.notification.findMany({
        where: { payload: { path: ["announcementId"], equals: id } },
      });
      expect(rows.map((row) => row.userId)).toEqual([ALICE_ID]);
    } finally {
      await retract(id);
    }
  });

  // Mutation: drop the raw DELETE FROM announcements from the purge in
  // routes/users.ts, or its NOT EXISTS (the second message then goes too).
  it("deletes a message sent to one person with their account, and no other", async () => {
    const tag = randomUUID();
    const user = await prisma.user.create({
      data: {
        subject: `reply-${tag}`,
        username: `re-${tag.slice(0, 8)}`,
        email: `re-${tag}@example.invalid`,
      },
    });
    const alice = await prisma.user.findUniqueOrThrow({
      where: { id: ALICE_ID },
    });
    const sent = async (title: string, username: string) => {
      expect(await send(`# ${title}\n\nMade up.`, true, username)).toBe(0);
      return prisma.announcement.findFirstOrThrow({ where: { title } });
    };
    const theirs = await sent(`Reply ${tag}`, user.username);
    const alices = await sent(`Other ${tag}`, alice.username);
    try {
      const res = await request(API_URL)
        .delete("/users/me")
        .set(as(user.subject));
      expect(res.status).toBe(204);
      const left = await prisma.announcement.findMany({
        where: { id: { in: [theirs.id, alices.id] } },
      });
      expect(left.map((row) => row.id)).toEqual([alices.id]);
    } finally {
      await retract(alices.id);
    }
  });

  it("resolves the title and body, and drops the row once the announcement is gone", async () => {
    const announcement = await prisma.announcement.create({
      data: { title: "Made-up title", body: "Made-up **body**" },
    });
    const notification = await prisma.notification.create({
      data: {
        userId: ALICE_ID,
        type: "announcement",
        payload: { announcementId: announcement.id },
      },
    });
    try {
      const res = await request(API_URL).get("/notifications").set(AUTH);
      expect(res.status).toBe(200);
      const row = res.body.find(
        (n: { id: string }) => n.id === notification.id,
      );
      expect(row.payload).toEqual({
        announcementId: announcement.id,
        title: "Made-up title",
        body: "Made-up **body**",
      });

      await prisma.announcement.delete({ where: { id: announcement.id } });
      const after = await request(API_URL).get("/notifications").set(AUTH);
      expect(
        after.body.some((n: { id: string }) => n.id === notification.id),
      ).toBe(false);
    } finally {
      await prisma.notification.deleteMany({ where: { id: notification.id } });
      await prisma.announcement.deleteMany({ where: { id: announcement.id } });
    }
  });
});

describe("PATCH /notifications/:id/read and DELETE /notifications/:id (fake auth = alice)", () => {
  it("404s for a non-existent notification id", async () => {
    const patchRes = await request(API_URL)
      .patch(`/notifications/${NONEXISTENT_ID}/read`)
      .set(AUTH);
    expect(patchRes.status).toBe(404);

    const deleteRes = await request(API_URL)
      .delete(`/notifications/${NONEXISTENT_ID}`)
      .set(AUTH);
    expect(deleteRes.status).toBe(404);
  });

  // 404, not 403: a foreign notification id must be indistinguishable from
  // one that does not exist, or the status confirms the id is real to someone
  // who cannot see it.
  it("404s when the notification belongs to another user", async () => {
    const bobNotification = await prisma.notification.create({
      data: {
        userId: BOB_ID,
        type: "topo_complete",
        payload: { jobId: "bobs-job" },
        read: false,
      },
    });
    try {
      const patchRes = await request(API_URL)
        .patch(`/notifications/${bobNotification.id}/read`)
        .set(AUTH);
      expect(patchRes.status).toBe(404);

      const deleteRes = await request(API_URL)
        .delete(`/notifications/${bobNotification.id}`)
        .set(AUTH);
      expect(deleteRes.status).toBe(404);

      // Confirm bob's notification was untouched.
      const after = await prisma.notification.findUnique({
        where: { id: bobNotification.id },
      });
      expect(after?.read).toBe(false);
    } finally {
      await prisma.notification.deleteMany({
        where: { id: bobNotification.id },
      });
    }
  });

  it("marks an owned notification read, then deletes it", async () => {
    const notification = await prisma.notification.create({
      data: {
        userId: ALICE_ID,
        type: "topo_complete",
        payload: { jobId: "alices-job" },
        read: false,
      },
    });
    try {
      const patchRes = await request(API_URL)
        .patch(`/notifications/${notification.id}/read`)
        .set(AUTH);
      expect(patchRes.status).toBe(200);
      expect(patchRes.body.read).toBe(true);

      // Logjam Web's "Mark as unread" is the same route with a body.
      const unreadRes = await request(API_URL)
        .patch(`/notifications/${notification.id}/read`)
        .set(AUTH)
        .send({ read: false });
      expect(unreadRes.status).toBe(200);
      expect(unreadRes.body.read).toBe(false);

      // Anything but a boolean false still marks it read.
      const junkRes = await request(API_URL)
        .patch(`/notifications/${notification.id}/read`)
        .set(AUTH)
        .send({ read: "no" });
      expect(junkRes.body.read).toBe(true);

      const deleteRes = await request(API_URL)
        .delete(`/notifications/${notification.id}`)
        .set(AUTH);
      expect(deleteRes.status).toBe(204);

      const after = await prisma.notification.findUnique({
        where: { id: notification.id },
      });
      expect(after).toBeNull();
    } finally {
      await prisma.notification.deleteMany({ where: { id: notification.id } });
    }
  });
});

afterAll(async () => {
  await prisma.$disconnect();
});
