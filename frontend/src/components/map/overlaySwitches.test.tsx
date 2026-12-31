import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { WAY_OVERLAYS } from "@logjam/shared";
import { hiddenPlaces, useOverlaySwitches } from "./overlaySwitches";

beforeEach(() => localStorage.clear());
const switches = () => renderHook(() => useOverlaySwitches());

describe("the Overlays switches", () => {
  // Mutation: start `hiddenWays` empty whatever `logjam.showWays` holds.
  it("keeps every way off for a browser that had Ways off", () => {
    localStorage.setItem("logjam.showWays", "false");
    const { result } = switches();
    expect(result.current.ways).toBe(false);
    expect(WAY_OVERLAYS.map(result.current.wayShown)).not.toContain(true);
    act(() => result.current.setWayShown("tracks", true));
    expect(result.current.ways).toBe(true);
    expect(WAY_OVERLAYS.filter(result.current.wayShown)).toEqual(["tracks"]);
  });

  // Mutation: read `logjam.showWays` after `logjam.hiddenWays`, or drop the
  // master's reset of the kinds.
  it("lets the Ways switch turn every kind on again, for good", () => {
    localStorage.setItem("logjam.showWays", "false");
    const first = switches();
    act(() => first.result.current.setWays(true));
    first.unmount();
    const { result } = switches();
    expect(WAY_OVERLAYS.every(result.current.wayShown)).toBe(true);
  });

  // Mutation: drop a validator.
  it("starts on over a bad stored value", () => {
    for (const key of ["hiddenPlaceTypes", "hiddenWays"])
      localStorage.setItem(`logjam.${key}`, '{"not":"a list"}');
    for (const key of ["showPlacePoints", "showSharedPlaces"])
      localStorage.setItem(`logjam.${key}`, '"off"');
    const { result } = switches();
    expect(result.current).toMatchObject({
      hiddenTypes: [],
      points: true,
      shared: true,
      ways: true,
      hiddenWays: [],
    });
  });
});

describe("what the sub-switches hide", () => {
  const own = [{ id: "mine", placeTypeId: "canyon" }];
  const shared = [{ id: "theirs", placeTypeId: "cave" }];
  const hide = (over: object) =>
    hiddenPlaces(own, shared, {
      hiddenTypes: [],
      shared: true,
      points: true,
      ...over,
    });

  // Mutation: leave shared places to the type switches alone, or let Place
  // points hide the pins.
  it("takes a hidden type or Shared with me off whole, Place points only the points", () => {
    expect([...hide({}).pointless]).toEqual([]);
    expect([...hide({ hiddenTypes: ["canyon"] }).hidden]).toEqual(["mine"]);
    expect([...hide({ shared: false }).hidden]).toEqual(["theirs"]);
    expect([...hide({ shared: false }).pointless]).toEqual(["theirs"]);
    const pointsOff = hide({ points: false });
    expect([...pointsOff.hidden]).toEqual([]);
    expect([...pointsOff.pointless]).toEqual(["mine", "theirs"]);
  });
});
