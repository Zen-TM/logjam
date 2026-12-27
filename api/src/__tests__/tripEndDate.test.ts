import { describe, it, expect, afterAll } from "vitest";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { filterTrips, type TTripLog } from "@logjam/shared";
import { API_URL, ALICE_SUB, as } from "./_actors";

// A trip's end date over REST, sync push and re-import, and the date filter
// GET /trips shares with shared/src/tripFilter.ts. The rule itself:
// lib/tripDates.unit.test.ts.
const AUTH = as(ALICE_SUB);
const CLIENT = { "x-logjam-client": "mobile/0.1.0-test" } as const;
const TAG = `end-date-${Date.now()}`;
const iso = (key: string) => `${key}T00:00:00.000Z`;

const api = () => request(API_URL);

async function create(body: Record<string, unknown>) {
  return api()
    .post("/trips")
    .set(AUTH)
    .send({ displayName: TAG, ...body });
}

async function patch(id: string, body: Record<string, unknown>) {
  return api().patch(`/trips/${id}`).set(AUTH).send(body);
}

async function push(op: Record<string, unknown>) {
  const res = await api()
    .post("/sync/push")
    .set(AUTH)
    .set(CLIENT)
    .send({
      protocol: 1,
      ops: [{ opId: randomUUID(), entity: "tripLog", ...op }],
    });
  expect(res.status).toBe(200);
  return res.body.results[0];
}

async function mine(query: Record<string, string> = {}): Promise<TTripLog[]> {
  const res = await api()
    .get("/trips")
    .query({ search: TAG, ...query })
    .set(AUTH);
  expect(res.status).toBe(200);
  return res.body;
}

afterAll(async () => {
  const ids = (await mine()).map((trip) => trip.id);
  if (ids.length > 0)
    await api().post("/trips/bulk/delete").set(AUTH).send({ ids });
});

describe("a trip's end date over REST", () => {
  // Mutation that turns it red: PATCH passes no stored row to
  // resolveTripEndDate.
  it("is stored, moved, cleared, and never before the start", async () => {
    const created = await create({ date: "2026-05-02", endDate: "2026-05-04" });
    expect(created.status).toBe(201);
    expect(created.body.endDate).toBe(iso("2026-05-04"));
    const id = created.body.id as string;

    // A date alone keeps the end, until it would pass it.
    expect((await patch(id, { date: "2026-05-03" })).body.endDate).toBe(
      iso("2026-05-04"),
    );
    expect((await patch(id, { date: "2026-06-10" })).body.endDate).toBe(
      iso("2026-06-11"),
    );

    const inverted = await patch(id, { endDate: "2026-06-09" });
    expect(inverted.status).toBe(400);
    expect(inverted.body.error).toBe("A trip can't end before it starts.");
    expect(
      (await create({ date: "2026-05-02", endDate: "2026-05-01" })).status,
    ).toBe(400);

    expect((await patch(id, { endDate: null })).body.endDate).toBeNull();
    expect(
      (await patch(id, { endDate: "2026-06-10" })).body.endDate,
    ).toBeNull();
    expect((await patch(id, { notes: "x" })).body.endDate).toBeNull();
  });

  // Mutation that turns it red: drop `endDate` from the `dateFrom` clause of
  // GET /trips.
  it("is found by a date filter on any of its days, as shared filterTrips finds it", async () => {
    await create({ date: "2027-03-05", endDate: "2027-03-08" });
    await create({ date: "2027-03-10" });
    const all = await mine();
    const ids = (trips: { id: string }[]) => trips.map((t) => t.id).sort();

    const ranges: Record<string, string>[] = [
      { dateFrom: "2027-03-08" },
      { dateFrom: "2027-03-09" },
      { dateTo: "2027-03-05" },
      { dateTo: "2027-03-04" },
      { dateFrom: "2027-03-06", dateTo: "2027-03-07" },
      { dateFrom: "2027-03-07", dateTo: "2027-03-10" },
    ];
    for (const range of ranges) {
      expect(ids(await mine(range)), JSON.stringify(range)).toEqual(
        ids(filterTrips(all, range)),
      );
    }
    expect(await mine({ dateFrom: "2027-03-08" })).toHaveLength(2);
    expect(
      await mine({ dateFrom: "2027-03-06", dateTo: "2027-03-07" }),
    ).toHaveLength(1);
  });
});

describe("a trip's end date over sync push", () => {
  // Mutation that turns it red: store the op's own `endDate` without
  // resolveTripEndDate.
  it("is checked against the row, shifted for a client without it, and receipted", async () => {
    const id = randomUUID();
    const created = await push({
      op: "create",
      id,
      fields: {
        date: "2026-07-04",
        endDate: "2026-07-05",
        displayName: TAG,
      },
    });
    expect(created.row.endDate).toBe(iso("2026-07-05"));
    const base = created.row.updatedAt as string;

    // The end alone, before the stored start.
    const inverted = await push({
      op: "update",
      id,
      fields: { endDate: "2026-07-03" },
    });
    expect(inverted.status).toBe("rejected");
    expect(inverted.error.message).toBe("A trip can't end before it starts.");

    // A build without the field moves the start past the end.
    const moved = await push({
      op: "update",
      id,
      baseUpdatedAt: base,
      fields: { date: "2026-07-11" },
    });
    expect(moved.row.endDate).toBe(iso("2026-07-12"));

    const stale = await push({
      op: "update",
      id,
      baseUpdatedAt: base,
      fields: { endDate: "2026-07-13" },
    });
    expect(stale.status).toBe("appliedWithConflict");
    expect(stale.conflicts).toEqual([
      { field: "endDate", serverValue: iso("2026-07-12") },
    ]);

    // A replay of what the row already holds owes nothing.
    const replay = await push({
      op: "update",
      id,
      baseUpdatedAt: base,
      fields: { endDate: "2026-07-13" },
    });
    expect(replay.status).toBe("applied");

    const cleared = await push({ op: "update", id, fields: { endDate: null } });
    expect(cleared.row.endDate).toBeNull();
  });
});

describe("a re-import over a trip with an end date", () => {
  // Mutation that turns it red: leave `endDate` out of `tripFields`
  // (lib/importSnapshot.ts).
  it("keeps the trip's length when it resets the date past the end, and Undo restores both", async () => {
    const row = {
      placeId: null,
      sourcePlaceName: TAG,
      displayName: TAG,
      date: "2028-09-10",
    };
    const importRows = (importBatchId: string) =>
      api()
        .post("/trips/bulk")
        .set(AUTH)
        .send({ importBatchId, trips: [row] });

    expect((await importRows(randomUUID())).body.imported).toBe(1);
    const [{ id }] = await mine({ dateFrom: "2028-09-01" });
    await patch(id, { date: "2028-09-02", endDate: "2028-09-04" });

    const batch = randomUUID();
    expect((await importRows(batch)).body.updated).toBe(1);
    const read = async () =>
      (await api().get(`/trips/${id}`).set(AUTH)).body as TTripLog;
    expect(await read()).toMatchObject({
      date: iso("2028-09-10"),
      endDate: iso("2028-09-12"),
    });

    expect((await api().delete(`/imports/${batch}`).set(AUTH)).status).toBe(
      200,
    );
    expect(await read()).toMatchObject({
      date: iso("2028-09-02"),
      endDate: iso("2028-09-04"),
    });
  });

  // Mutation that turns it red: restore the old end without comparing it with
  // the start the user has since moved (`restoreBatch`, lib/importSnapshot.ts).
  it("keeps a start the user moved past the old end, and Undo does not invert it", async () => {
    const row = {
      placeId: null,
      sourcePlaceName: TAG,
      displayName: TAG,
      date: "2029-09-10",
    };
    const importRows = (importBatchId: string) =>
      api()
        .post("/trips/bulk")
        .set(AUTH)
        .send({ importBatchId, trips: [row] });

    await importRows(randomUUID());
    const [{ id }] = await mine({ dateFrom: "2029-09-01" });
    await patch(id, { date: "2029-09-02", endDate: "2029-09-04" });
    const batch = randomUUID();
    await importRows(batch);
    await patch(id, { date: "2029-09-11" });

    expect((await api().delete(`/imports/${batch}`).set(AUTH)).status).toBe(
      200,
    );
    expect((await api().get(`/trips/${id}`).set(AUTH)).body).toMatchObject({
      date: iso("2029-09-11"),
      endDate: iso("2029-09-12"),
    });
  });
});
