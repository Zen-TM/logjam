import { randomUUID } from "crypto";
import { afterEach, describe, expect, it } from "vitest";
import request from "supertest";
import { HeadObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";

import prisma from "../services/prisma";
import { s3 } from "../services/awsClients";
import { ALICE_ID } from "./_actors";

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
type Shared = Awaited<ReturnType<typeof sharedPhoto>>;
