import { randomUUID } from "node:crypto";
import { afterAll, describe, it, expect } from "vitest";
import request from "supertest";
import {
  API_URL,
  as,
  ALICE_SUB,
  BOB_SUB,
  BOB_ID,
  CANYON_TYPE_ID,
} from "./_actors";

// Requires `make dev` (Postgres + MiniStack + API on :8080, AUTH_MODE=fake).
// A place holds routes, never a track file: its times would tell a sharee when
// the owner was there.

const GPX = Buffer.from(
  '<?xml version="1.0"?><gpx version="1.1" creator="test"><trk><trkseg>' +
    '<trkpt lat="-33.70" lon="150.30"></trkpt><trkpt lat="-33.71" lon="150.31"></trkpt>' +
    "</trkseg></trk></gpx>",
);
const GPX_TYPE = "application/gpx+xml";
const CLIENT = { "x-logjam-client": "mobile/0.1.0-test" } as const;
const REFUSAL =
  "A place holds routes, not files. Add it to the place again to make a route from it.";

const RECORDING = {
  linkedType: "none",
  origin: "track",
  filename: "walk.gpx",
  mediaType: GPX_TYPE,
  metadata: {
    bbox: [150.3, -33.71, 150.31, -33.7],
    distanceM: 1500,
    durationMs: 60_000,
    elevationGainM: 0,
    elevationLossM: 0,
    pointCount: 2,
    startedAt: "2026-03-14T20:30:00.000Z",
    endedAt: "2026-03-14T20:31:00.000Z",
  },
};

const places: string[] = [];
const files: string[] = [];
afterAll(async () => {
  for (const id of files) {
    await request(API_URL).delete(`/media/${id}`).set(as(ALICE_SUB));
  }
  for (const id of places) {
    await request(API_URL).delete(`/places/${id}`).set(as(ALICE_SUB));
  }
});

/** A place of alice's shared with bob. */
async function sharedPlace(): Promise<string> {
  const res = await request(API_URL).post("/places").set(as(ALICE_SUB)).send({
    placeTypeId: CANYON_TYPE_ID,
    name: "Track Test Place",
    latitude: -33.7,
    longitude: 150.3,
  });
  expect(res.status).toBe(201);
  const id = res.body.id as string;
  places.push(id);
  const share = await request(API_URL)
    .post(`/places/${id}/share`)
    .set(as(ALICE_SUB))
    .send({ sharedWithUserId: BOB_ID });
  expect(share.status).toBe(201);
  return id;
}

/** A recording of alice's in the account, on no place or trip. */
async function recording(): Promise<string> {
  const presign = await request(API_URL)
    .post("/media/presign")
    .set(as(ALICE_SUB))
    .send({ ...RECORDING, sizeBytes: GPX.length });
  expect(presign.status, JSON.stringify(presign.body)).toBe(201);
  const put = await fetch(presign.body.displayUploadUrl, {
    method: "PUT",
    headers: { "Content-Type": GPX_TYPE },
    body: GPX,
  });
  expect(put.ok).toBe(true);
  const id = presign.body.mediaId as string;
  files.push(id);
  const confirm = await request(API_URL)
    .post(`/media/${id}/confirm`)
    .set(as(ALICE_SUB))
    .send(RECORDING);
  expect(confirm.status).toBe(201);
  expect(confirm.body.color).toMatch(/^#[0-9a-f]{6}$/);
  return id;
}

/** Everything a sync of `sub`'s serves, as one string. */
async function delta(sub: string): Promise<string> {
  let served = "";
  for (let cursor = "", more = true; more; ) {
    const page = await request(API_URL)
      .get("/sync/delta")
      .query({ cursor })
      .set(as(sub))
      .set(CLIENT);
    expect(page.status).toBe(200);
    served += JSON.stringify(page.body.changes);
    cursor = page.body.cursor;
    more = page.body.hasMore;
  }
  return served;
}

describe("a place holds no track file", () => {
  // Mutation: drop `refuseFileOnPlace` from POST /media/presign, for any one
  // of the three types.
  it.each([
    ["a.gpx", GPX_TYPE],
    ["a.kml", "application/vnd.google-earth.kml+xml"],
    ["a.geojson", "application/geo+json"],
  ])("refuses the upload of %s onto a place", async (filename, mediaType) => {
    const res = await request(API_URL)
      .post("/media/presign")
      .set(as(ALICE_SUB))
      .send({
        linkedType: "place",
        linkedId: await sharedPlace(),
        filename,
        mediaType,
        sizeBytes: GPX.length,
      });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(REFUSAL);
  });

  // Mutation: drop `refuseFileOnPlace` from POST /media/:id/confirm, and a
  // presign for a trip is confirmed onto a place.
  it("refuses the confirm onto a place", async () => {
    const res = await request(API_URL)
      .post(`/media/${randomUUID()}/confirm`)
      .set(as(ALICE_SUB))
      .send({
        linkedType: "place",
        linkedId: await sharedPlace(),
        filename: "a.gpx",
        mediaType: GPX_TYPE,
      });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(REFUSAL);
  });

  // Mutation: let PATCH /media/:id/link set a place again. Each of bob's three
  // reads then serves the recording, start time and all.
  it("keeps a recording put on a shared place from the sharee", async () => {
    const placeId = await sharedPlace();
    const id = await recording();

    // What the older Logjam GPS sends.
    const link = await request(API_URL)
      .patch(`/media/${id}/link`)
      .set(as(ALICE_SUB))
      .send({ linkedType: "place", linkedId: placeId });
    expect(link.status).toBe(400);
    expect(link.body.error).toBe(REFUSAL);

    // What a client does instead: a route made from it.
    const route = await request(API_URL)
      .post("/routes")
      .set(as(ALICE_SUB))
      .send({
        name: "From a walk",
        placeId,
        points: [
          [150.3, -33.7],
          [150.31, -33.71],
        ],
      });
    expect(route.status).toBe(201);

    const place = await request(API_URL)
      .get(`/places/${placeId}`)
      .set(as(BOB_SUB));
    expect(place.status).toBe(200);
    expect(JSON.stringify(place.body)).not.toContain(id);

    const download = await request(API_URL)
      .post("/media/download-urls")
      .set(as(BOB_SUB))
      .send({ ids: [id] });
    expect(JSON.stringify(download.body)).not.toContain("http");

    const served = await delta(BOB_SUB);
    // The premise: bob syncs this place and the route made from the recording.
    expect(served).toContain(route.body.id);
    expect(served).not.toContain(id);

    await request(API_URL)
      .delete(`/routes/${route.body.id}`)
      .set(as(ALICE_SUB));
  });
});
