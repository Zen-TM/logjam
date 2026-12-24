import { afterEach, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import prisma from "../services/prisma";
import {
  API_URL,
  ALICE_ID,
  ALICE_SUB,
  BOB_ID,
  BOB_SUB,
  CANYON_TYPE_ID,
  MARKER_TYPE_ID,
  as,
} from "./_actors";

// A plan place's sources. alice leads the plan; bob is an active member.
// Its own file: planItemsNew.test.ts is at its rate-limit budget.

let planId: string;

beforeEach(async () => {
  const res = await request(API_URL)
    .post("/plans")
    .set(as(ALICE_SUB))
    .send({ name: "Test sources plan" });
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

const add = (sub: string, body: object) =>
  request(API_URL).post(`/plans/${planId}/items`).set(as(sub)).send(body);

describe("a plan place's sources", () => {
  const sources: [string, string][] = [["Guide", "https://example.com/a"]];
  const make = (fieldValues: object) =>
    add(BOB_SUB, {
      kind: "place",
      new: {
        placeTypeId: MARKER_TYPE_ID,
        name: "Test sourced",
        latitude: -33.7,
        longitude: 150.2,
        fieldValues,
      },
    });
  const edit = (id: string, body: object) =>
    request(API_URL)
      .patch(`/plans/${planId}/items/place/${id}`)
      .set(as(BOB_SUB))
      .send(body);

  // Mutation: drop refuseSources from either route, or the key from either
  // allow list.
  it("takes a place's sources, compare-and-set, refusing all but capped http(s) pairs", async () => {
    const made = await make({ _sources: sources });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const id = made.body.item.id;
    expect(made.body.item.fieldValues).toEqual({ _sources: sources });

    const next: [string, string][] = [["", "http://example.com/b"]];
    const saved = await edit(id, {
      fieldValues: { _sources: { from: sources, to: next } },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const stale = await edit(id, {
      fieldValues: { _sources: { from: sources, to: null } },
    });
    expect(stale.status).toBe(409);
    // An older build's edit names no sources and keeps them (ADR 0022).
    const renamed = await edit(id, {
      name: { from: "Test sourced", to: "Test renamed" },
    });
    expect(renamed.body.fieldValues).toEqual({ _sources: next });

    for (const [bad, status] of [
      [[["x", "javascript:alert(1)"]], 400],
      [[["x", `https://example.com/${"a".repeat(2000)}`]], 400],
      [[["x".repeat(201), ""]], 400],
      // Stored as sent, so the caps count the padding a trim would drop.
      [[["x" + " ".repeat(200), ""]], 400],
      [[["x", `https://example.com/${" ".repeat(2000)}`]], 400],
      [[[" ".repeat(201), ""]], 400],
      [[["x", " ".repeat(2001)]], 400],
      [[["x"]], 400],
      ["https://example.com", 400],
      [[], 400],
      [Array.from({ length: 51 }, () => ["x", ""]), 413],
    ] as const) {
      const refused = await edit(id, {
        fieldValues: { _sources: { from: next, to: bad } },
      });
      expect(refused.status, JSON.stringify(bad).slice(0, 60)).toBe(status);
      expect((await make({ _sources: bad })).status).toBe(status);
    }
    expect((await make({ _other: "x" })).status).toBe(400);
  });

  // Mutation: drop the internal keys in reconcileCopiedPlace.
  it("travels from the adder's place into the plan and out through Save a copy", async () => {
    const own = await request(API_URL)
      .post("/places")
      .set(as(BOB_SUB))
      .send({
        name: "Test sourced gully",
        latitude: -33.6,
        longitude: 150.3,
        placeTypeId: CANYON_TYPE_ID,
        fieldValues: { _sources: sources },
      });
    expect(own.status, JSON.stringify(own.body)).toBe(201);
    const added = await add(BOB_SUB, { kind: "place", id: own.body.id });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    const plan = await request(API_URL)
      .get(`/plans/${planId}`)
      .set(as(ALICE_SUB));
    expect(
      plan.body.places.find((p: { id: string }) => p.id === added.body.item.id)
        .fieldValues._sources,
    ).toEqual(sources);
    const saved = await request(API_URL)
      .post(`/plans/${planId}/items/place/${added.body.item.id}/save`)
      .set(as(ALICE_SUB))
      .send({});
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    expect(saved.body.fieldValues._sources).toEqual(sources);
    await request(API_URL)
      .delete(`/places/${saved.body.id}`)
      .set(as(ALICE_SUB));
    await request(API_URL).delete(`/places/${own.body.id}`).set(as(BOB_SUB));
  });
});
