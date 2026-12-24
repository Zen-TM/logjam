import { afterEach, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { PLAN_DOCUMENT_MAX_BYTES } from "@logjam/shared";
import prisma from "../services/prisma";
import {
  API_URL,
  ALICE_ID,
  ALICE_SUB,
  BOB_ID,
  BOB_SUB,
  CAROL_SUB,
  as,
} from "./_actors";

// The photos and PDFs a plan takes and nothing else does. alice leads the
// plan; bob is an active member and the one who adds; carol is not in it.
//
// Requires `make dev` (Postgres + MiniStack + API). Every plan and row here
// is the test's own; the sweep removes them.

let planId: string;

const PDF = Buffer.from("%PDF-1.4\n%%EOF\n", "utf8");
const pdf = { filename: "Test notes – été.pdf", mediaType: "application/pdf" };

async function used(userId: string): Promise<bigint> {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: { storageUsedBytes: true },
  });
  return user.storageUsedBytes;
}

const items = () => `/plans/${planId}/items`;
const presign = (sub: string, body: object = {}) =>
  request(API_URL)
    .post(`${items()}/media/presign`)
    .set(as(sub))
    .send({ ...pdf, sizeBytes: PDF.length, ...body });

/** Presign, PUT, confirm, as both clients do. */
async function addDocument(
  sub: string,
  body: { filename: string; mediaType: string } = pdf,
  storedType = body.mediaType,
) {
  const signed = await presign(sub, body);
  expect(signed.status, JSON.stringify(signed.body)).toBe(201);
  const put = await fetch(signed.body.displayUploadUrl, {
    method: "PUT",
    headers: { "Content-Type": storedType },
    body: PDF,
  });
  expect(put.ok).toBe(true);
  const res = await request(API_URL)
    .post(`${items()}/media/${signed.body.mediaId}/confirm`)
    .set(as(sub))
    .send(body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.item;
}

beforeEach(async () => {
  const res = await request(API_URL)
    .post("/plans")
    .set(as(ALICE_SUB))
    .send({ name: "Test documents plan" });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  planId = res.body.id;
  await prisma.tripPlanMember.create({
    data: {
      planId,
      userId: BOB_ID,
      status: "active",
      role: "member",
      invitedById: ALICE_ID,
    },
  });
});

afterEach(async () => {
  await request(API_URL).delete(`/plans/${planId}`).set(as(ALICE_SUB));
});

describe("a photo or PDF in a plan", () => {
  // Mutation: store it with origin "import", and it takes a way's colour;
  // charge anyone but the adder; drop refund() from the media delete.
  it("is every member's to read, charged to its adder and refunded on delete", async () => {
    const before = await used(BOB_ID);
    const item = await addDocument(BOB_SUB);
    expect(await used(BOB_ID)).toBe(before + BigInt(PDF.length));
    expect(item.item).toMatchObject({ origin: null, color: null });

    const plan = await request(API_URL)
      .get(`/plans/${planId}`)
      .set(as(ALICE_SUB));
    const [file] = plan.body.files;
    expect(file).toMatchObject({
      id: item.id,
      addedBy: { id: BOB_ID },
      chargedTo: { id: BOB_ID },
    });
    expect(
      Buffer.from(await (await fetch(file.item.displayUrl)).arrayBuffer()),
    ).toEqual(PDF);
    expect((await fetch(file.downloadUrl)).ok).toBe(true);

    const gone = await request(API_URL)
      .delete(`${items()}/media/${item.id}`)
      .set(as(BOB_SUB));
    expect(gone.status).toBe(204);
    expect(await used(BOB_ID)).toBe(before);
  });

  it.each([
    ["image/jpeg", "a.jpg"],
    ["image/png", "a.png"],
    ["image/webp", "a.webp"],
  ])("takes a %s", async (mediaType, filename) => {
    const item = await addDocument(BOB_SUB, { mediaType, filename });
    expect(item.item).toMatchObject({ mediaType, thumbnailUrl: null });
  });

  // Mutation: drop `contentType` from toMediaItem's PDF, and a member's
  // "PDF" stored as a web page opens as one in someone else's browser.
  it("opens as a PDF whatever type the upload stored", async () => {
    const item = await addDocument(BOB_SUB, pdf, "text/html");
    const opened = await fetch(item.item.displayUrl);
    expect(opened.headers.get("content-type")).toBe("application/pdf");
  });

  // Mutation: check planDocumentKind before the size, or widen it to any type.
  it("refuses any other type, and one over the limit", async () => {
    for (const [mediaType, filename] of [
      ["video/mp4", "a.mp4"],
      ["image/svg+xml", "a.svg"],
      ["text/html", "a.html"],
      ["application/zip", "a.zip"],
      ["application/pdf", " "],
    ])
      expect(
        (await presign(BOB_SUB, { mediaType, filename })).status,
        mediaType,
      ).toBe(400);
    expect(
      (await presign(BOB_SUB, { sizeBytes: PLAN_DOCUMENT_MAX_BYTES + 1 }))
        .status,
    ).toBe(413);
  });

  // Mutation: add application/pdf to mediaCategory(), and an account, a place
  // and a trip log all take one.
  it("is a PDF nowhere but a plan", async () => {
    const place = await prisma.place.findFirstOrThrow({
      where: { ownerId: BOB_ID },
    });
    const trip = await prisma.tripLog.findFirstOrThrow({
      where: { userId: BOB_ID },
    });
    for (const target of [
      { linkedType: "place", linkedId: place.id },
      { linkedType: "tripLog", linkedId: trip.id },
      { linkedType: "none", origin: "import", metadata: {} },
    ]) {
      const res = await request(API_URL)
        .post("/media/presign")
        .set(as(BOB_SUB))
        .send({ ...pdf, ...target, sizeBytes: PDF.length });
      expect(res.status, target.linkedType).toBe(400);
    }
  });

  // The boundary: who may read or write one. Mutation: requirePlanWrite →
  // resolveUser alone in presign; or serve a plan to a member who was removed.
  it("is a 404 to someone not in the plan, and to a member once removed", async () => {
    const item = await addDocument(BOB_SUB);
    const attempts = (sub: string) => [
      request(API_URL).get(`/plans/${planId}`).set(as(sub)),
      presign(sub),
      request(API_URL)
        .post(`${items()}/media/${item.id}/confirm`)
        .set(as(sub))
        .send(pdf),
      request(API_URL)
        .post(`${items()}/media/${item.id}/save`)
        .set(as(sub))
        .send({}),
      request(API_URL).delete(`${items()}/media/${item.id}`).set(as(sub)),
    ];
    for (const res of await Promise.all(attempts(CAROL_SUB)))
      expect(res.status).toBe(404);
    const removed = await request(API_URL)
      .delete(`/plans/${planId}/members/${BOB_ID}?status=active`)
      .set(as(ALICE_SUB));
    expect(removed.status).toBe(204);
    for (const res of await Promise.all(attempts(BOB_SUB)))
      expect(res.status).toBe(404);
  });

  // Mutation: drop the planDocumentKind check from the save route, and an old
  // Logjam GPS build's Save a copy puts a PDF in the account's own files.
  it("can't be saved to an account, and is in no list or sync of one", async () => {
    const item = await addDocument(BOB_SUB);
    const photo = await addDocument(BOB_SUB, {
      filename: "a.png",
      mediaType: "image/png",
    });
    for (const { id } of [item, photo]) {
      const res = await request(API_URL)
        .post(`${items()}/media/${id}/save`)
        .set(as(ALICE_SUB))
        .send({});
      expect(res.status).toBe(403);
      // Nor taken in by the copy that adds one of the caller's own files.
      const copied = await request(API_URL)
        .post(items())
        .set(as(BOB_SUB))
        .send({ kind: "media", id });
      expect(copied.status).toBe(404);
    }
    for (const sub of [ALICE_SUB, BOB_SUB]) {
      const own = await request(API_URL).get("/media/standalone").set(as(sub));
      expect(own.status).toBe(200);
      let cursor: string | undefined;
      let delta = "";
      let more = true;
      for (let page = 0; more && page < 50; page++) {
        const res = await request(API_URL)
          .get("/sync/delta")
          .query(cursor ? { cursor } : {})
          .set({ ...as(sub), "x-logjam-client": "test/1.0.0" });
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        delta += JSON.stringify(res.body);
        cursor = res.body.cursor;
        more = res.body.hasMore;
      }
      expect(more).toBe(false);
      // The delta was read: it holds the account's own rows.
      expect(delta.length).toBeGreaterThan(1000);
      for (const { id } of [item, photo]) {
        expect(JSON.stringify(own.body)).not.toContain(id);
        expect(delta).not.toContain(id);
      }
    }
  });
});
