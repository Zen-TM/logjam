import { describe, it, expect } from "vitest";
import request from "supertest";
import prisma from "../services/prisma";
import { ALICE_ID } from "./_actors";

// Logjam GPS polls these two lists each time it comes to the front, and sends
// back the ETag of the copy it has (`apiFetchIfChanged`), so an unchanged list
// costs a 304 instead of the whole list. Express does this by default. If it
// stops, the polls still work and quietly download everything every time.
// Requires `make dev` running with AUTH_MODE=fake (requests = seeded alice).
const API_URL = process.env.API_URL ?? "http://localhost:8080";
const AUTH = { Authorization: "Bearer fake-token" } as const;

describe("the lists Logjam GPS polls", () => {
  // Mutation: `app.set("etag", false)` in index.ts, and both answer 200 with
  // the whole list every time.
  it.each(["/notifications", "/plans"])(
    "%s answers 304 to the ETag of an unchanged response",
    async (path) => {
      const first = await request(API_URL).get(path).set(AUTH);
      expect(first.status).toBe(200);
      const etag = first.headers.etag;
      expect(etag).toBeTruthy();

      const again = await request(API_URL)
        .get(path)
        .set({ ...AUTH, "If-None-Match": etag });
      expect(again.status).toBe(304);
      expect(again.text).toBe("");
    },
  );

  // Mutation: stop sending X-Total-Count on the inbox, or send it only on a
  // 200. It is a header the ETag does not cover, so Logjam GPS reads it off
  // the 304 (`apiFetchIfChanged`).
  it("sends the inbox's total on a 304 too", async () => {
    const first = await request(API_URL).get("/notifications").set(AUTH);
    expect(first.headers["x-total-count"]).toBeDefined();
    const again = await request(API_URL)
      .get("/notifications")
      .set({ ...AUTH, "If-None-Match": first.headers.etag });
    expect(again.status).toBe(304);
    expect(again.headers["x-total-count"]).toBe(first.headers["x-total-count"]);
  });

  // Mutation: an ETag over something other than the body (a constant, a
  // route-level cache), and a phone keeps an inbox the server has moved on from.
  it("changes the inbox's ETag when the inbox changes", async () => {
    const before = await request(API_URL).get("/notifications").set(AUTH);
    const notification = await prisma.notification.create({
      data: {
        userId: ALICE_ID,
        type: "topo_complete",
        payload: {},
        read: false,
      },
    });
    try {
      const after = await request(API_URL)
        .get("/notifications")
        .set({ ...AUTH, "If-None-Match": before.headers.etag });
      expect(after.status).toBe(200);
      expect(after.headers.etag).not.toBe(before.headers.etag);
    } finally {
      await prisma.notification.deleteMany({ where: { id: notification.id } });
    }
  });
});
