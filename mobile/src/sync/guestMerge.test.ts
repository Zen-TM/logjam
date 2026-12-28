// A guest who imported the RopeWiki list signs in to an account that already
// has it (ADR 0007). Real SQLite and the real local writes: every case is a
// claim about rows and queued ops.
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ropeWikiIdOf,
  SYNC_GIVE_UP_AFTER_MS,
  SYSTEM_PLACE_TYPE_IDS,
  type SyncDeltaPlaceRow,
} from "@logjam/shared";

import { markNoResponse } from "../api/noResponse";

const { createSchemaSql } = await import("./mirrorSchema");

let sqlite = new DatabaseSync(":memory:");
const db = {
  runAsync: (sql: string, ...params: unknown[]) => {
    sqlite.prepare(sql).run(...(params as never[]));
    return Promise.resolve({ changes: 0, lastInsertRowId: 0 });
  },
  getFirstAsync: (sql: string, ...params: unknown[]) =>
    Promise.resolve(sqlite.prepare(sql).get(...(params as never[])) ?? null),
  getAllAsync: (sql: string, ...params: unknown[]) =>
    Promise.resolve(sqlite.prepare(sql).all(...(params as never[]))),
};
const state = new Map<string, string>();
vi.mock("./syncDb", () => ({
  getSyncDb: () => Promise.resolve(db),
  notifyMirrorChanged: () => {},
  withSyncTransaction: async <T>(_db: unknown, task: () => Promise<T>) => {
    sqlite.exec("BEGIN");
    try {
      const result = await task();
      sqlite.exec("COMMIT");
      return result;
    } catch (err) {
      sqlite.exec("ROLLBACK");
      throw err;
    }
  },
  getSyncStateValue: (key: string) => Promise.resolve(state.get(key) ?? null),
  setSyncStateValue: (key: string, value: string) =>
    Promise.resolve(void state.set(key, value)),
  clearSyncStateValue: (key: string) => Promise.resolve(void state.delete(key)),
}));
vi.mock("./mediaSyncBridge", () => ({ scheduleMutationSync: () => {} }));
vi.mock("expo-file-system/legacy", () => ({
  deleteAsync: () => Promise.resolve(),
}));
vi.mock("expo-crypto", async () => ({
  randomUUID: (await import("node:crypto")).randomUUID,
}));

class ApplyError extends Error {}
/** What the account answers the first pull with. */
let pull: () => Promise<void> = () => Promise.resolve();
vi.mock("./deltaPull", () => ({
  SyncApplyError: ApplyError,
  runDeltaPull: () => pull(),
}));
const toasts: string[] = [];
vi.mock("../ui", () => ({
  toastQueue: {
    publish: ({ message }: { message: { text: string } }) =>
      toasts.push(message.text),
  },
}));

const {
  createPlaceLinkLocal,
  createPlaceLocal,
  createRouteLocal,
  createTripLocal,
  loadOutboxRows,
} = await import("./outbox");
const { getMirrorPlace, listMirrorPlaces, upsertPlace } = await import(
  "./mirrorStore"
);
const { combineGuestPlaces, GUEST_PLACES_KEY, noteGuestPlaces } = await import(
  "./guestMerge"
);

const ACCOUNT_ID = "10000000-0000-4000-8000-000000000001";
const PAGE = 42;
const link = (page = PAGE) => [
  ["RopeWiki", `http://ropewiki.com/index.php?curid=${page}`],
];

const guestCanyon = (
  over: Partial<Parameters<typeof createPlaceLocal>[0]> = {},
) =>
  createPlaceLocal({
    name: "Example Canyon",
    latitude: -33.5,
    longitude: 150.4,
    placeTypeId: SYSTEM_PLACE_TYPE_IDS.canyon,
    ...over,
    fieldValues: { _sources: link(), ...over.fieldValues },
  });

const accountCanyon = (over: Partial<SyncDeltaPlaceRow> = {}) =>
  upsertPlace(
    db as never,
    {
      id: ACCOUNT_ID,
      syncRole: "owner",
      ownerId: "user-1",
      name: "Example Canyon (account)",
      altNames: [],
      latitude: -33.5,
      longitude: 150.4,
      placeTypeId: SYSTEM_PLACE_TYPE_IDS.canyon,
      notes: null,
      gaugeId: null,
      elevation: null,
      fieldValues: { _sources: link() },
      foreignFields: null,
      forkedFromId: null,
      ropeWikiId: PAGE,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      ...over,
    } as SyncDeltaPlaceRow,
    [],
  );

/** Sign in: the note is made, then the first cycle combines. */
async function signIn(): Promise<void> {
  await noteGuestPlaces();
  await combineGuestPlaces("user-1");
}

const ops = async () =>
  (await loadOutboxRows()).map((row) => ({
    entity: row.entity,
    op: row.op,
    id: row.entity_id,
    fields: JSON.parse(row.fields_json ?? "{}") as Record<string, unknown>,
  }));
const placeIds = async () => (await listMirrorPlaces()).map((p) => p.id);

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  sqlite.exec(createSchemaSql());
  state.clear();
  toasts.length = 0;
  pull = () => accountCanyon();
});

describe("combineGuestPlaces", () => {
  // Mutation: skip `fold`, and both copies stay.
  it("keeps the account's canyon and uploads no second one", async () => {
    await guestCanyon();
    await signIn();
    expect(await placeIds()).toEqual([ACCOUNT_ID]);
    expect(await ops()).toEqual([]);
    expect(toasts).toEqual([
      "1 canyon was already in your account, so the two were combined.",
    ]);
  });

  // Mutation: let the guest's value win, or drop its notes when both have some.
  it("fills what the account's lacks and keeps both notes", async () => {
    pull = () =>
      accountCanyon({
        notes: "Account notes",
        fieldValues: { _sources: link(), v_grade: 3 },
      });
    await guestCanyon({
      notes: "Guest notes",
      elevation: 900,
      fieldValues: { v_grade: 5, a_grade: 2 },
    });
    await signIn();
    const fields = {
      notes: "Account notes\n\nGuest notes",
      elevation: 900,
      fieldValues: { _sources: link(), v_grade: 3, a_grade: 2 },
    };
    const kept = await getMirrorPlace(ACCOUNT_ID);
    expect(kept).toMatchObject({ name: "Example Canyon (account)", ...fields });
    expect(await ops()).toEqual([
      { entity: "place", op: "update", id: ACCOUNT_ID, fields },
    ]);
  });

  const point = (n: number) => ({
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    name: `Abseil ${n}`,
    latitude: -33.5,
    longitude: 150.4,
  });

  // Mutation: leave `points` out of `additionsTo`, or take the guest's list.
  it("puts the guest's points after the account's", async () => {
    pull = () => accountCanyon({ points: [point(1)] });
    await guestCanyon({ points: [point(2)] });
    await signIn();
    expect((await getMirrorPlace(ACCOUNT_ID))?.points).toEqual([
      point(1),
      point(2),
    ]);
  });

  // Mutation: drop the cap check, and the fold throws or loses points.
  it("leaves both places when their points are over the cap", async () => {
    const many = Array.from({ length: 30 }, (_, i) => point(i));
    pull = () => accountCanyon({ points: many });
    const guest = await guestCanyon({
      points: many.map((_, i) => point(i + 100)),
    });
    await signIn();
    expect((await placeIds()).sort()).toEqual([ACCOUNT_ID, guest].sort());
  });

  // Mutation: skip a place the account shares, and the user finds it twice.
  // What a guest adds to it is shared like any later edit (ADR 0007).
  it("combines a place the account shares with friends", async () => {
    pull = async () => {
      await accountCanyon();
      sqlite
        .prepare(
          "INSERT INTO place_shares (id, place_id, direction) VALUES ('s', ?, 'out')",
        )
        .run(ACCOUNT_ID);
    };
    await guestCanyon({ notes: "Guest notes" });
    await signIn();
    expect(await placeIds()).toEqual([ACCOUNT_ID]);
    expect((await getMirrorPlace(ACCOUNT_ID))?.notes).toBe("Guest notes");
  });

  // Mutation: leave out the outbox rewrite, or any one mirror table.
  it("moves the trips, photos, way and links across", async () => {
    const guest = await guestCanyon();
    const other = await guestCanyon({
      name: "Other",
      fieldValues: { _sources: link(7) },
    });
    const trip = await createTripLocal({
      date: "2026-02-01T00:00:00.000Z",
      places: [
        { id: guest, name: "Example Canyon" },
        { id: other, name: "Other" },
      ],
    });
    const route = await createRouteLocal({
      name: "In",
      points: [
        [150.4, -33.5],
        [150.5, -33.6],
      ],
      placeId: guest,
    });
    const joined = await createPlaceLinkLocal(guest, other);
    sqlite
      .prepare(
        "INSERT INTO media (id, linked_type, linked_id, media_type) VALUES ('photo', 'place', ?, 'image/jpeg')",
      )
      .run(guest);
    sqlite
      .prepare(
        `INSERT INTO outbox (op_id, entity, op, entity_id, fields_json, state, created_at)
         VALUES ('o', 'media', 'create', 'photo', ?, 'queued', '')`,
      )
      .run(JSON.stringify({ linkedType: "place", linkedId: guest }));

    await signIn();

    const sent = await ops();
    expect(JSON.stringify(sent)).not.toContain(guest);
    const fieldsOf = (id: string) => sent.find((op) => op.id === id)!.fields;
    expect(fieldsOf(trip).placeIds).toEqual([ACCOUNT_ID, other]);
    expect(fieldsOf(route).placeId).toBe(ACCOUNT_ID);
    expect(fieldsOf("photo").linkedId).toBe(ACCOUNT_ID);
    expect(Object.values(fieldsOf(joined)).sort()).toEqual(
      [ACCOUNT_ID, other].sort(),
    );

    const one = (sql: string) => sqlite.prepare(sql).get();
    expect(one("SELECT places_json AS v FROM trip_logs")).toEqual({
      v: JSON.stringify([
        { id: ACCOUNT_ID, name: "Example Canyon (account)" },
        { id: other, name: "Other" },
      ]),
    });
    expect(one("SELECT place_id AS v FROM routes")).toEqual({ v: ACCOUNT_ID });
    expect(one("SELECT linked_id AS v FROM media")).toEqual({ v: ACCOUNT_ID });
    expect(
      one("SELECT a_place_id AS a, b_place_id AS b FROM place_links"),
    ).toEqual({
      a: [ACCOUNT_ID, other].sort()[0],
      b: [ACCOUNT_ID, other].sort()[1],
    });
  });

  // Mutation: skip `freeTheWay`: the API would take the account's route off.
  it("keeps the guest's way on its own when the account's has one", async () => {
    pull = async () => {
      await accountCanyon();
      sqlite
        .prepare(
          "INSERT INTO routes (id, place_id, name, points_json) VALUES ('theirs', ?, 'Theirs', '[]')",
        )
        .run(ACCOUNT_ID);
    };
    const guest = await guestCanyon();
    const route = await createRouteLocal({
      name: "Mine",
      points: [
        [150.4, -33.5],
        [150.5, -33.6],
      ],
      placeId: guest,
    });
    sqlite
      .prepare(
        "INSERT INTO media (id, linked_type, linked_id, media_type, origin) VALUES ('gpx', 'place', ?, 'application/gpx+xml', 'import')",
      )
      .run(guest);
    await signIn();
    expect(await placeIds()).toEqual([ACCOUNT_ID]);
    expect((await ops()).map((op) => [op.id, op.fields.placeId])).toEqual([
      [route, null],
    ]);
    expect(
      sqlite.prepare("SELECT id, place_id FROM routes ORDER BY name").all(),
    ).toEqual([
      { id: route, place_id: null },
      { id: "theirs", place_id: ACCOUNT_ID },
    ]);
    expect(
      sqlite.prepare("SELECT linked_type, linked_id FROM media").get(),
    ).toEqual({ linked_type: "none", linked_id: null });
  });

  // Mutation: drop any one condition in `foldGuestPlaces`.
  it.each<[string, () => Promise<unknown>, () => Promise<unknown>]>([
    [
      "a friend's place",
      () => accountCanyon({ syncRole: "shared" }),
      () => guestCanyon(),
    ],
    [
      "a place of another type",
      () => accountCanyon({ placeTypeId: SYSTEM_PLACE_TYPE_IDS.campsite }),
      () => guestCanyon(),
    ],
    [
      "another RopeWiki page of the same name and spot",
      () => accountCanyon({ name: "Example Canyon", ropeWikiId: 7 }),
      () => guestCanyon(),
    ],
    [
      "a place with no RopeWiki page",
      () => accountCanyon({ ropeWikiId: null, fieldValues: {} }),
      () => guestCanyon({ fieldValues: { _sources: [] } }),
    ],
  ])("leaves %s alone", async (_what, account, guest) => {
    pull = () => account().then(() => {});
    await guest();
    const before = await ops();
    await signIn();
    expect(await listMirrorPlaces()).toHaveLength(2);
    expect(await ops()).toEqual(before);
    expect(toasts).toEqual([]);
  });

  // Mutation: keep `held` whole, and two guest places fold into one.
  it("combines one guest place per canyon", async () => {
    await guestCanyon();
    await guestCanyon();
    await signIn();
    const left = await listMirrorPlaces();
    expect(left).toHaveLength(2);
    expect(left.map(ropeWikiIdOf)).toEqual([PAGE, PAGE]);
  });

  // Mutation: catch a failed pull like an unreadable one, and offline sign-in
  // uploads the duplicates once there is signal.
  it("waits for the account's places when there is no signal", async () => {
    await guestCanyon();
    pull = () => Promise.reject(new Error("Network request failed"));
    await expect(signIn()).rejects.toThrow("Network request failed");
    expect(state.has(GUEST_PLACES_KEY)).toBe(true);
    pull = () => accountCanyon();
    await combineGuestPlaces("user-1");
    expect(await placeIds()).toEqual([ACCOUNT_ID]);
    expect(state.has(GUEST_PLACES_KEY)).toBe(false);
  });

  // Mutation: never give up, and a server that keeps answering with an error
  // holds the guest's work on the phone for good; or tally an unanswered pull,
  // and a trip out of signal ends in duplicates.
  it("gives up on a day of error answers, never on no signal", async () => {
    vi.useFakeTimers();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const guest = await guestCanyon();
    const refused = () => Promise.reject(new Error("API error 500"));
    const offline = () => Promise.reject(markNoResponse(new Error("offline")));
    await noteGuestPlaces();
    pull = offline;
    for (let i = 0; i < 9; i += 1)
      await expect(combineGuestPlaces("user-1")).rejects.toThrow("offline");
    // The first error answer, however long after the sign-in, starts the day.
    vi.advanceTimersByTime(SYNC_GIVE_UP_AFTER_MS * 2);
    pull = refused;
    for (let i = 0; i < 9; i += 1)
      await expect(combineGuestPlaces("user-1")).rejects.toThrow("500");
    vi.advanceTimersByTime(SYNC_GIVE_UP_AFTER_MS);
    pull = offline;
    await expect(combineGuestPlaces("user-1")).rejects.toThrow("offline");
    pull = refused;
    await combineGuestPlaces("user-1");
    expect(state.has(GUEST_PLACES_KEY)).toBe(false);
    expect(await placeIds()).toEqual([guest]);
    error.mockRestore();
    vi.useRealTimers();
  });

  // Mutation: rethrow these, and nothing the guest made ever goes up.
  it("gives up, changing nothing, on what would fail every time", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const guest = await guestCanyon();
    await createTripLocal({
      date: "2026-02-01T00:00:00.000Z",
      places: [{ id: guest, name: "Example Canyon" }],
    });
    const before = await ops();
    pull = () => Promise.reject(new ApplyError());
    await signIn();
    pull = () => accountCanyon();
    sqlite.exec(`UPDATE trip_logs SET places_json = places_json || 'x'`);
    await signIn();
    expect(error).toHaveBeenCalledTimes(2);
    expect(await ops()).toEqual(before);
    expect(await placeIds()).toContain(guest);
    expect(state.has(GUEST_PLACES_KEY)).toBe(false);
    error.mockRestore();
  });

  // Mutation: drop the check of the note, and every cycle pulls twice.
  it("runs only after a sign-in with places waiting", async () => {
    const asked = vi.fn(() => Promise.resolve());
    pull = asked;
    await signIn();
    await guestCanyon();
    await combineGuestPlaces("user-1");
    expect(asked).not.toHaveBeenCalled();
  });
});
