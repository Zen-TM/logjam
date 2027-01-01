import { createHash, randomBytes, randomUUID } from "crypto";
import { afterEach, describe, expect, it } from "vitest";
import request from "supertest";
import { HeadObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";

import prisma from "../services/prisma";
import { s3 } from "../services/awsClients";
import { lockAccount } from "../lib/deleteMedia";
import { ALICE_ID, as, BOB_ID, BOB_SHARED_PLACE_ID, BOB_SUB } from "./_actors";
import { waitForLockWaiter } from "./_waitForLock";

// One stored photo held by several rows: the same picture on a trip and on a
// place. Requires a running local API with AUTH_MODE=fake (alice).
const API_URL = process.env.API_URL ?? "http://localhost:8080";
const AUTH = { Authorization: "Bearer fake-token" } as const;
const Bucket = process.env.S3_BUCKET_MEDIA ?? "";
const BYTES = 1000n;

const stored = (Key: string) =>
  s3.send(new HeadObjectCommand({ Bucket, Key })).then(
    () => true,
    () => false,
  );
const used = async () =>
  (
    await prisma.user.findUniqueOrThrow({
      where: { id: ALICE_ID },
      select: { storageUsedBytes: true },
    })
  ).storageUsedBytes;

async function makePlace(): Promise<string> {
  const { id } = await prisma.place.create({
    data: {
      ownerId: ALICE_ID,
      name: "Shared photo canyon",
      latitude: -33.5,
      longitude: 150.3,
      placeTypeId: (await prisma.placeType.findFirstOrThrow()).id,
    },
  });
  return id;
}
async function makeTrip(): Promise<string> {
  const { id } = await prisma.tripLog.create({
    data: { userId: ALICE_ID, date: new Date("2026-01-01") },
  });
  return id;
}

const made: { places: string[]; trips: string[]; media: string[] } = {
  places: [],
  trips: [],
  media: [],
};
afterEach(async () => {
  await prisma.media.deleteMany({ where: { id: { in: made.media } } });
  await prisma.place.deleteMany({ where: { id: { in: made.places } } });
  await prisma.tripLog.deleteMany({ where: { id: { in: made.trips } } });
  made.places = [];
  made.trips = [];
  made.media = [];
});

/** One stored, once-charged file with a row on a new place and a new trip. */
async function sharedPhoto() {
  const placeId = await makePlace();
  const tripId = await makeTrip();
  made.places.push(placeId);
  made.trips.push(tripId);
  const [onPlace, onTrip] = [randomUUID(), randomUUID()];
  made.media.push(onPlace, onTrip);
  // Named after the trip's row, as if the trip had it first.
  const key = `media/${ALICE_ID}/${onTrip}/display.jpg`;
  await s3.send(
    new PutObjectCommand({ Bucket, Key: key, Body: Buffer.from("photo") }),
  );
  await prisma.media.createMany({
    data: [
      { id: onPlace, linkedType: "place", linkedId: placeId },
      { id: onTrip, linkedType: "tripLog", linkedId: tripId },
    ].map((row) => ({
      ...row,
      ownerId: ALICE_ID,
      s3KeyDisplay: key,
      mediaType: "image/jpeg",
      filename: "shared.jpg",
      fileSizeBytes: BYTES,
    })),
  });
  // The charge, with headroom so freeing it twice isn't hidden by the clamp.
  await prisma.user.update({
    where: { id: ALICE_ID },
    data: { storageUsedBytes: { increment: 3n * BYTES } },
  });
  return { placeId, tripId, onPlace, onTrip, key };
}
const del = async (path: string) =>
  expect((await request(API_URL).delete(path).set(AUTH)).status).toBe(204);

describe("a stored photo held by two rows", () => {
  // Mutation: return every deleted row's keys and bytes from deleteOwnedMedia
  // (lib/deleteMedia.ts), and the first delete takes the other row's photo.
  it.each([
    ["the photo", (p: Shared) => [`/media/${p.onTrip}`, `/media/${p.onPlace}`]],
    [
      "its trip, then its place",
      (p: Shared) => [`/trips/${p.tripId}`, `/places/${p.placeId}`],
    ],
    [
      "its place, then its trip",
      (p: Shared) => [`/places/${p.placeId}`, `/trips/${p.tripId}`],
    ],
  ])("stays until the last row goes: %s", async (_name, paths) => {
    const photo = await sharedPhoto();
    const before = await used();
    const [first, last] = paths(photo);
    await del(first);
    expect(await stored(photo.key)).toBe(true);
    expect(await used()).toBe(before);
    await del(last);
    expect(await stored(photo.key)).toBe(false);
    expect(await used()).toBe(before - BYTES);
  });

  // Mutation: drop lockAccount from deleteOwnedMedia. Each delete then sees
  // the other's row still there and neither frees the file.
  it("is freed once by two deletes at once", async () => {
    for (let round = 0; round < 5; round++) {
      const photo = await sharedPhoto();
      const before = await used();
      await Promise.all([
        del(`/media/${photo.onTrip}`),
        del(`/media/${photo.onPlace}`),
      ]);
      expect(await stored(photo.key)).toBe(false);
      expect(await used()).toBe(before - BYTES);
    }
  });
});

const sha256 = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("base64");

describe("uploading a file the account already stores", () => {
  const presign = (
    bytes: Buffer,
    link: { linkedType: string; linkedId: string },
    headers: Record<string, string> = AUTH,
    extra: Record<string, unknown> = {},
  ) =>
    request(API_URL)
      .post("/media/presign")
      .set(headers)
      .send({
        ...link,
        filename: "a.jpg",
        mediaType: "image/jpeg",
        sizeBytes: bytes.length,
        thumbnailSizeBytes: bytes.length,
        contentHash: sha256(bytes),
        ...extra,
      });

  async function upload(
    bytes: Buffer,
    link: { linkedType: string; linkedId: string },
    file = { filename: "a.jpg", mediaType: "image/jpeg" },
  ) {
    const { status, body } = await presign(bytes, link, AUTH, file);
    expect(status).toBe(201);
    made.media.push(body.mediaId);
    const put = (url: string, headers: Record<string, string>) =>
      fetch(url, {
        method: "PUT",
        headers,
        body: new Uint8Array(bytes),
      }).then((res) => expect(res.status).toBe(200));
    await put(body.displayUploadUrl, {
      "Content-Type": file.mediaType,
      "x-amz-checksum-sha256": sha256(bytes),
    });
    await put(body.thumbnailUploadUrl, { "Content-Type": "image/jpeg" });
    const confirm = await request(API_URL)
      .post(`/media/${body.mediaId}/confirm`)
      .set(AUTH)
      .send({ ...link, ...file });
    expect(confirm.status).toBe(201);
    return body.mediaId as string;
  }

  async function tripAndPlace() {
    const tripId = await makeTrip();
    const placeId = await makePlace();
    made.trips.push(tripId);
    made.places.push(placeId);
    return {
      trip: { linkedType: "tripLog", linkedId: tripId },
      place: { linkedType: "place", linkedId: placeId },
    };
  }

  // Mutation: drop the attachStoredFile call from presign, or stop storing
  // the hash at confirm, and the second add asks for a second upload. Limit
  // either to photos and the video's does.
  it.each([
    { filename: "a.jpg", mediaType: "image/jpeg" },
    { filename: "a.mp4", mediaType: "video/mp4" },
  ])("adds $mediaType to a second place, uncharged", async (file) => {
    const { trip, place } = await tripAndPlace();
    const bytes = randomBytes(64);
    const first = await upload(bytes, trip, file);
    const before = await used();

    const again = await presign(bytes, place, AUTH, file);
    expect(again.status).toBe(200);
    made.media.push(again.body.id);
    expect(again.body.id).not.toBe(first);
    expect(again.body.linkedId).toBe(place.linkedId);
    expect(again.body).not.toHaveProperty("displayUploadUrl");
    expect(await used()).toBe(before);
    const got = await fetch(again.body.displayUrl);
    expect(Buffer.from(await got.arrayBuffer()).equals(bytes)).toBe(true);

    await del(`/media/${first}`);
    expect((await fetch(again.body.displayUrl)).status).toBe(200);
  });

  // Mutation: move the check below assertHasStorageQuota in presign.
  it("adds it even when the storage is full", async () => {
    const { trip, place } = await tripAndPlace();
    const bytes = randomBytes(64);
    await upload(bytes, trip);
    const { storageQuotaBytes } = await prisma.user.findUniqueOrThrow({
      where: { id: ALICE_ID },
    });
    await prisma.user.update({
      where: { id: ALICE_ID },
      data: { storageQuotaBytes: 0n },
    });
    try {
      const again = await presign(bytes, place);
      expect(again.status).toBe(200);
      made.media.push(again.body.id);
      expect((await presign(randomBytes(64), place)).status).toBe(507);
    } finally {
      await prisma.user.update({
        where: { id: ALICE_ID },
        data: { storageQuotaBytes },
      });
    }
  });

  // Mutation: drop `ownerId` from attachStoredFile's lookup.
  it("never matches another account's photo", async () => {
    const { trip } = await tripAndPlace();
    const bytes = randomBytes(64);
    await upload(bytes, trip);
    const bobs = await presign(
      bytes,
      { linkedType: "place", linkedId: BOB_SHARED_PLACE_ID },
      as(BOB_SUB),
    );
    expect(bobs.status).toBe(201);
    expect(bobs.body).toHaveProperty("displayUploadUrl");
  });

  // Mutation: drop the lookup by id from attachStoredFile.
  it("answers a presign sent twice at once with one row", async () => {
    const { trip, place } = await tripAndPlace();
    const bytes = randomBytes(64);
    await upload(bytes, trip);
    const mediaId = randomUUID();
    made.media.push(mediaId);
    const replies = await Promise.all(
      [1, 2, 3].map(() => presign(bytes, place, AUTH, { mediaId })),
    );
    expect(replies.map((r) => [r.status, r.body.id])).toEqual(
      Array(3).fill([200, mediaId]),
    );
  });

  // Mutation: drop lockAccount from attachStoredFile. The add then doesn't
  // wait its turn, and can keep a file that is about to go.
  it.each([
    ["the add is first", true],
    ["the delete is first", false],
  ])("never points at a file a delete took: %s", async (_name, addFirst) => {
    const { trip, place } = await tripAndPlace();
    const bytes = randomBytes(64);
    const only = await upload(bytes, trip);
    // Both requests queue behind this lock, in the order they are sent.
    const sent = await prisma.$transaction(
      async (tx) => {
        await lockAccount(tx, ALICE_ID);
        const add = () => presign(bytes, place).then((res) => res);
        const remove = () => del(`/media/${only}`);
        const first = addFirst ? add() : remove();
        await waitForLockWaiter(1, "FOR NO KEY UPDATE");
        const second = addFirst ? remove() : add();
        await waitForLockWaiter(2, "FOR NO KEY UPDATE");
        return { first, second };
      },
      { timeout: 25_000 },
    );
    const [first, second] = await Promise.all([sent.first, sent.second]);
    const added = (addFirst ? first : second) as request.Response;
    expect(added.status).toBe(addFirst ? 200 : 201);
    if (!addFirst) return;
    made.media.push(added.body.id);
    expect((await fetch(added.body.displayUrl)).status).toBe(200);
  });

  // Mutation: leave contentHash off the rows copyPlaceMedia writes.
  it("matches a photo that came with a copied place", async () => {
    const { place } = await tripAndPlace();
    const bytes = randomBytes(64);
    await upload(bytes, place);
    await prisma.placeShare.create({
      data: {
        placeId: place.linkedId,
        sharedById: ALICE_ID,
        sharedWithId: BOB_ID,
      },
    });
    const copy = await request(API_URL)
      .post(`/places/${place.linkedId}/copy`)
      .set(as(BOB_SUB))
      .send({ copyMedia: true });
    expect(copy.status).toBe(201);
    const copied = await prisma.media.findFirstOrThrow({
      where: { ownerId: BOB_ID, contentHash: sha256(bytes) },
    });
    made.media.push(copied.id);
    made.places.push(copied.linkedId as string);
    const again = await presign(
      bytes,
      { linkedType: "place", linkedId: BOB_SHARED_PLACE_ID },
      as(BOB_SUB),
    );
    expect(again.status).toBe(200);
    made.media.push(again.body.id);
  });

  // Mutation: skip parseContentHash's shape check.
  it("refuses a hash that isn't one", async () => {
    const { place } = await tripAndPlace();
    const res = await presign(randomBytes(64), place, AUTH, {
      contentHash: "abc",
    });
    expect(res.status).toBe(400);
  });
});
type Shared = Awaited<ReturnType<typeof sharedPhoto>>;
