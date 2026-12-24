import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TripPlanSectionView, TripPlanView } from "@logjam/shared";
import { usePlaces, type TPlace } from "./placeUtils";
import { usePlan, withSavedRow } from "./plansApi";

// A save shows the row the API answered with while the read behind it is still
// out. Here that read never comes back.

const never = () => new Promise<Response>(() => {});
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { "X-Total-Count": "1" } });

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function answerOnce(body: unknown) {
  vi.stubEnv("VITE_AUTH_MODE", "fake");
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValueOnce(json(body)).mockImplementation(never),
  );
}

describe("a saved row shows before the refetch", () => {
  // Mutation: drop `withSaved` from `usePlaces`' refetch.
  it("renames a place in the list", async () => {
    answerOnce([{ id: "p1", name: "Old" }]);
    const { result } = renderHook(() => usePlaces(true));
    await waitFor(() => expect(result.current.places).toHaveLength(1));
    act(() => result.current.refetch({ id: "p1", name: "New" } as TPlace));
    expect(result.current.places[0].name).toBe("New");
  });

  // Mutation: drop `setView(options.saved)` from `usePlan`'s refetch.
  it("renames a plan", async () => {
    answerOnce({ id: "a", name: "Old" });
    const { result } = renderHook(() => usePlan("a"));
    await waitFor(() => expect(result.current.view).not.toBeNull());
    act(() =>
      result.current.refetch({
        saved: { id: "a", name: "New" } as TripPlanView,
      }),
    );
    expect(result.current.view?.name).toBe("New");
  });

  // Mutation: lay the row over the plan as it was when Save was pressed.
  it("keeps what landed in the plan while a section's save was out", async () => {
    const plan = {
      id: "a",
      sections: [{ id: "s1", title: "Old" }],
      forms: [],
      places: [],
      routes: [],
      files: [],
    } as unknown as TripPlanView;
    answerOnce(plan);
    const { result } = renderHook(() => usePlan("a"));
    await waitFor(() => expect(result.current.view).not.toBeNull());
    const { refetch } = result.current;
    const routes = [{ id: "r1" }] as TripPlanView["routes"];
    act(() => result.current.setView({ ...plan, routes }));
    act(() =>
      refetch({ savedRow: { id: "s1", title: "New" } as TripPlanSectionView }),
    );
    expect(result.current.view?.sections[0].title).toBe("New");
    expect(result.current.view?.routes).toEqual(routes);
  });

  // Mutation: return `plan` as it was from `withSavedRow`.
  it("puts a plan's saved section in its place, the rest untouched", () => {
    const plan = {
      sections: [
        { id: "s1", title: "Old" },
        { id: "s2", title: "Gear" },
      ],
      forms: [{ id: "f1" }],
      places: [{ id: "p1" }],
      routes: [],
      files: [],
    } as unknown as TripPlanView;
    const saved = { id: "s1", title: "New" } as TripPlanSectionView;
    expect(withSavedRow(plan, saved)).toEqual({
      ...plan,
      sections: [saved, plan.sections[1]],
    });
  });
});
