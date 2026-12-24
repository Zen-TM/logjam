import { describe, expect, it, vi } from "vitest";

import { getMirrorTrip, listMirrorTrips } from "./mirrorStore";

const trip = {
  id: "t1",
  places_json: JSON.stringify([{ id: "p1", name: "Old name" }]),
};

vi.mock("./syncDb", () => ({
  getSyncDb: async () => ({
    getAllAsync: async (sql: string) =>
      sql.includes("FROM places") ? [{ id: "p1", name: "New name" }] : [trip],
    getFirstAsync: async () => trip,
  }),
  notifyMirrorChanged: vi.fn(),
}));

describe("a trip's places after a rename", () => {
  // Mutation: return `rows.map(rowToTrip)`, the names the row was synced with.
  it("reads the name the place has now", async () => {
    const [listed] = await listMirrorTrips();
    expect(listed.places).toEqual([{ id: "p1", name: "New name" }]);
    expect((await getMirrorTrip("t1"))?.places).toEqual(listed.places);
  });
});
