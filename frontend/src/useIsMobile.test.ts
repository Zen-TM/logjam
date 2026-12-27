import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PHONE_LANDSCAPE, useIsMobile } from "./useIsMobile";

// A phone's viewport, and whether it is printing, as matchMedia reports them.
let state = { narrow: true, print: false, sideways: false };
const listeners = new Set<() => void>();
const set = (next: Partial<typeof state>) =>
  act(() => {
    state = { ...state, ...next };
    for (const listener of listeners) listener();
  });

vi.stubGlobal("matchMedia", (query: string) => ({
  get matches() {
    if (!query.startsWith("print")) return state.narrow;
    return state.print || (state.sideways && query.includes(PHONE_LANDSCAPE));
  },
  addEventListener: (_: string, listener: () => void) =>
    listeners.add(listener),
  removeEventListener: (_: string, listener: () => void) =>
    listeners.delete(listener),
}));

afterEach(() => {
  state = { narrow: true, print: false, sideways: false };
});

describe("useIsMobile", () => {
  // Mutation: return the width query alone, and a phone's print is laid out
  // wide, the side panel remounts, and the plan summary prints blank.
  it("keeps a phone's answer while printing on wider paper", () => {
    const { result } = renderHook(() => useIsMobile());
    expect(result.current).toBe(true);
    set({ print: true, narrow: false });
    expect(result.current).toBe(true);
    set({ print: false });
    expect(result.current).toBe(false);
  });

  // Mutation: hold for "print" alone, and turning a phone sideways and back
  // remounts the page under the notice, dropping a half-typed form.
  it("keeps a phone's answer while it is held sideways", () => {
    const { result } = renderHook(() => useIsMobile());
    set({ sideways: true, narrow: false });
    expect(result.current).toBe(true);
    set({ sideways: false, narrow: true });
    expect(result.current).toBe(true);
  });
});
