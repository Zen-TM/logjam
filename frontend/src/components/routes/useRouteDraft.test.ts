import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { RoutePoint } from "@logjam/shared";
import { useRouteDraft } from "./useRouteDraft";

const A: RoutePoint = [150.3, -33.7];
const B: RoutePoint = [150.31, -33.71];
const MID: RoutePoint = [150.305, -33.705];
const MID2: RoutePoint = [150.308, -33.708];

describe("useRouteDraft undo", () => {
  // Mutation: push history in `commit` without going through `withUndoStep`.
  it("spends no undo step on an action that changed nothing", () => {
    const { result } = renderHook(() => useRouteDraft());
    act(() => result.current.addAnchor(A));
    act(() => result.current.addAnchor(B));
    act(() => result.current.deleteAnchorAt(9));
    act(() => result.current.undo());
    expect(result.current.points).toEqual([A]);
  });

  // Mutation: route `applySnap` through `commit`.
  it("takes back the user's click, not the snapped run that followed it", () => {
    const { result } = renderHook(() => useRouteDraft());
    act(() => result.current.addAnchor(A));
    act(() => result.current.addAnchor(B));
    act(() => result.current.applySnap(A, B, [MID, MID2]));
    expect(result.current.points).toEqual([MID, MID2]);
    act(() => result.current.undo());
    expect(result.current.points).toEqual([A]);
  });

  // Mutation: make `clear` call `reset`, which forgets the history.
  it("brings the points back after Clear", () => {
    const { result } = renderHook(() => useRouteDraft());
    act(() => result.current.addAnchor(A));
    act(() => result.current.addAnchor(B));
    act(() => result.current.clear());
    expect(result.current.points).toEqual([]);
    act(() => result.current.undo());
    expect(result.current.points).toEqual([A, B]);
  });
});
