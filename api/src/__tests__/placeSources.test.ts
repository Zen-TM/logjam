import { describe, expect, it, afterAll } from "vitest";
import request from "supertest";
import { randomUUID } from "node:crypto";
import prisma from "../services/prisma";
import {
  API_URL,
  ALICE_ID,
  ALICE_SUB,
  CANYON_TYPE_ID,
  MARKER_TYPE_ID,
  as,
} from "./_actors";

// An own place's sources, on every write that can set them.

const NAME = "Test own sources";
type Pair = [string, string];
const good: Pair[] = [["Guide", "https://example.com/a"]];
const many = (n: number): Pair[] =>
  Array.from({ length: n }, (_, i) => [`${i}`, `https://example.com/${i}`]);
const BAD: [Pair[], number][] = [
  [[["x", "javascript:alert(1)"]], 400],
  [[["x", "example.org/x"]], 400],
  [[["x".repeat(201), ""]], 400],
  [[["x", `https://example.com/${"a".repeat(2000)}`]], 400],
  [many(51), 413],
];

afterAll(async () => {
  await prisma.place.deleteMany({
    where: { ownerId: ALICE_ID, name: { startsWith: NAME } },
  });
});

const body = (name: string, fieldValues: object) => ({
  placeTypeId: MARKER_TYPE_ID,
  name,
  latitude: -33.7,
  longitude: 150.2,
  fieldValues,
});
const post = (name: string, fieldValues: object) =>
  request(API_URL)
    .post("/places")
    .set(as(ALICE_SUB))
    .send(body(name, fieldValues));
const patch = (id: string, send: object) =>
  request(API_URL).patch(`/places/${id}`).set(as(ALICE_SUB)).send(send);
const push = (op: "create" | "update", id: string, fields: object) =>
  request(API_URL)
    .post("/sync/push")
    .set(as(ALICE_SUB))
    .set({ "x-logjam-client": "mobile/0.1.0-test" })
    .send({
      protocol: 1,
      ops: [{ opId: randomUUID(), entity: "place", op, id, fields }],
    });
const stored = async (id: string) =>
  (await prisma.place.findUniqueOrThrow({ where: { id } })).fieldValues;

/** A row written past the API, holding what it now refuses. */
const legacy = () =>
  prisma.place.create({
    data: {
      ...body(`${NAME} legacy`, { _sources: [["Old", "example.org/x"]] }),
      ownerId: ALICE_ID,
    },
  });

describe("an own place's sources", () => {
  // Mutation: drop refuseSources from POST or PATCH in routes/places.ts.
  it("POST and PATCH refuse all but capped http(s) pairs", async () => {
    const made = await post(NAME, { _sources: good });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    for (const [bad, status] of BAD) {
      expect((await post(NAME, { _sources: bad })).status).toBe(status);
      const refused = await patch(made.body.id, {
        fieldValues: { _sources: bad },
      });
      expect(refused.status, JSON.stringify(bad).slice(0, 60)).toBe(status);
    }
    expect(await stored(made.body.id)).toEqual({ _sources: good });
  });

  // Mutation: drop refuseSources from either branch of applyPlaceOp.
  it("a pushed create or update is rejected, with a sentence", async () => {
    const id = randomUUID();
    const make = await push("create", id, body(NAME, { _sources: many(51) }));
    expect(make.body.results[0]).toMatchObject({
      status: "rejected",
      error: { code: 413, message: "A place can have up to 50 sources." },
    });
    expect((await push("create", id, body(NAME, {}))).status).toBe(200);
    for (const [bad, status] of BAD) {
      const res = await push("update", id, {
        fieldValues: { _sources: bad },
      });
      expect(res.body.results[0]).toMatchObject({
        status: "rejected",
        error: { code: status },
      });
    }
    expect(await stored(id)).toEqual({});
  });

  // Mutation: stop passing the stored values to refuseSources.
  it("never refuses a list an edit leaves as stored", async () => {
    const place = await legacy();
    const fieldValues = place.fieldValues as object;
    const renamed = await patch(place.id, {
      name: `${NAME} renamed`,
      fieldValues,
    });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    const pushed = await push("update", place.id, {
      name: `${NAME} pushed`,
      fieldValues,
    });
    expect(pushed.body.results[0].status).not.toBe("rejected");
  });

  // Mutation: drop sourcesRefusal from validateInput in routes/placesBulk.ts.
  it("an import refuses the row with the bad list and lands the rest", async () => {
    const res = await request(API_URL)
      .post("/places/bulk")
      .set(as(ALICE_SUB))
      .send({
        importBatchId: randomUUID(),
        placeTypeId: CANYON_TYPE_ID,
        rows: [[["x", "example.org/x"]], good].map((_sources, i) => ({
          data: body(`${NAME} row ${i}`, { _sources }),
          resolution: { kind: "create" },
        })),
      });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.created).toBe(1);
    expect(res.body.errors).toEqual([
      {
        rowIndex: 0,
        message: "A source's link must start with http:// or https://.",
      },
    ]);
  });

  // Mutation: drop warnLeftOut's push, or the cap in unionSources.
  it("a merge past the cap keeps every stored source and says what it left out", async () => {
    const made = await post(`${NAME} full`, { _sources: many(49) });
    const incoming: Pair[] = [
      ["a", "https://example.com/new-a"],
      ["b", "https://example.com/new-b"],
    ];
    const res = await request(API_URL)
      .post("/places/bulk")
      .set(as(ALICE_SUB))
      .send({
        importBatchId: randomUUID(),
        placeTypeId: MARKER_TYPE_ID,
        rows: [
          {
            data: body(`${NAME} full`, { _sources: incoming }),
            resolution: { kind: "merge", placeId: made.body.id },
          },
        ],
      });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.errors).toEqual([]);
    expect(res.body.warnings).toEqual([
      {
        rowIndex: 0,
        message: "Sources not added: 1. A place can have up to 50.",
      },
    ]);
    expect(await stored(made.body.id)).toEqual({
      _sources: [...many(49), incoming[0]],
    });
  });
});
