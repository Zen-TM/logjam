import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TRoute } from "../../placeUtils";

const api = vi.hoisted(() => ({
  createRoute: vi.fn(async (data: { name: string }) => ({ id: data.name })),
  deleteRoute: vi.fn(async () => {}),
}));
vi.mock("../../placeUtils", () => api);

import {
  addFileRoutes,
  drawExitPanel,
  drawTarget,
  ownAttachableRoutes,
} from "./addWayModel";

const route = (over: Partial<TRoute>) =>
  ({ id: "r", ownerId: "me", placeId: null, name: "Line", ...over }) as TRoute;

const trk = (name: string) =>
  `<trk><name>${name}</name><trkseg><trkpt lat="-33" lon="150"/><trkpt lat="-33.1" lon="150.1"/></trkseg></trk>`;
const gpx = `<gpx version="1.1" creator="t">${trk("In")}${trk("Out")}</gpx>`;

beforeEach(() => vi.clearAllMocks());

describe("ownAttachableRoutes", () => {
  // Mutation: drop the owner test, and a route shared with the user is
  // offered although the API refuses to re-link it.
  it("offers only the user's own routes, narrowed by name", () => {
    const list = [
      route({ id: "a", name: "Claustral" }),
      route({ id: "b", name: "Other", ownerId: "them" }),
      route({ id: "c", name: "Tiger" }),
    ];
    const ids = (q: string, user: string | null = "me") =>
      ownAttachableRoutes(list, user, "p", q).map((r) => r.id);
    expect(ids("")).toEqual(["a", "c"]);
    expect(ids(" clau")).toEqual(["a"]);
    expect(ids("", null)).toEqual([]);
  });

  // Mutation: drop the placeId test, and a route on another place is moved
  // off it, revoking that place's sharees' sight of it, without being asked.
  it("leaves out routes on another place, and keeps this place's own", () => {
    const list = [
      route({ id: "free" }),
      route({ id: "here", placeId: "p" }),
      route({ id: "away", placeId: "q" }),
    ];
    expect(ownAttachableRoutes(list, "me", "p", "").map((r) => r.id)).toEqual([
      "free",
      "here",
    ]);
  });
});

// The hand-over from a place's "Draw a route on the map" to the Route tool and
// back (App holds the state; these are its decisions).
describe("drawing a route for a place", () => {
  // Mutation: drop the `editingRouteId ?` guard, and editing a route that was
  // armed from a place links it to that place.
  it("arms for the place, and an edit never links", () => {
    expect(drawTarget(null, "p1")).toBe("p1");
    expect(drawTarget("r1", "p1")).toBeNull();
    expect(drawTarget(null, null)).toBeNull();
  });

  // Mutation: send a place-armed cancel to "ways", and backing out of the pen
  // strands the user in the Ways list; ignore drawPlanId, and a plan's pen
  // leaves for the list the way was never meant for.
  it("leaves the tool for the plan or place it came from, else the way or the list", () => {
    const base = {
      drawPlanId: null,
      drawPlaceId: null,
      editingRouteId: null,
      selectedWayId: null,
    };
    expect(drawExitPanel({ ...base, drawPlanId: "plan1" })).toBe("plan-detail");
    expect(drawExitPanel({ ...base, drawPlaceId: "p1" })).toBe("place-detail");
    expect(
      drawExitPanel({ ...base, editingRouteId: "r1", selectedWayId: "r1" }),
    ).toBe("way-detail");
    expect(
      drawExitPanel({ ...base, editingRouteId: "r1", selectedWayId: "r2" }),
    ).toBe("ways");
    expect(drawExitPanel(base)).toBe("ways");
  });
});

describe("addFileRoutes", () => {
  const add = (held: number, target = vi.fn(async () => "p")) =>
    addFileRoutes({
      fileName: "a.gpx",
      text: gpx,
      name: "a",
      held,
      target,
    });

  it("makes a route on the place for each track", async () => {
    expect(await add(0)).toBe(2);
    expect(api.createRoute.mock.calls.map(([data]) => data)).toMatchObject([
      { name: "In", placeId: "p" },
      { name: "Out", placeId: "p" },
    ]);
  });

  // Mutation: ask for the target before counting the room, and a place still
  // being added is made for a file that is then refused.
  it("touches nothing when the tracks don't fit", async () => {
    const target = vi.fn(async () => "p");
    await expect(add(19, target)).rejects.toThrow("room for 1");
    expect(target).not.toHaveBeenCalled();
    expect(api.createRoute).not.toHaveBeenCalled();
  });
});
