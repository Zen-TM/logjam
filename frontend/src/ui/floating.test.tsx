import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useAnchoredPosition } from "./floating";

let fire: () => void = () => undefined;
globalThis.ResizeObserver = class {
  constructor(callback: () => void) {
    fire = callback;
  }
  observe() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const rect = (top: number, left: number, width: number, height: number) =>
  ({
    top,
    left,
    width,
    height,
    right: left + width,
    bottom: top + height,
  }) as DOMRect;

function setup(anchorTop: number) {
  const anchor = document.createElement("button");
  const floating = document.createElement("div");
  const at = { top: anchorTop };
  const want = { height: 100 };
  anchor.getBoundingClientRect = () => rect(at.top, 100, 40, 40);
  floating.getBoundingClientRect = () => rect(0, 0, 200, want.height);
  const hook = renderHook(() =>
    useAnchoredPosition(
      true,
      { current: anchor },
      { current: floating },
      "bottom-start",
      8,
      true,
    ),
  );
  return { floating, at, want, hook };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("useAnchoredPosition", () => {
  // Mutation that turns it red: pass `keep: undefined` (choose afresh on
  // every placement), as the hook did before it held a side.
  it("keeps the side it first chose when the panel grows, and scrolls inside the room", () => {
    vi.stubGlobal("innerWidth", 1000);
    vi.stubGlobal("innerHeight", 800);
    const { floating, want } = setup(400);
    expect(floating.style.top).toBe("448px");
    want.height = 380;
    fire();
    // Room below is 800 - 8 - 440 - 8 = 344: it stays below and is capped there.
    expect(floating.style.top).toBe("448px");
    expect(floating.style.maxHeight).toBe("344px");
  });

  // Mutation that turns it red: leave `side` set when the anchor's rect changes.
  it("chooses afresh when the anchor moves", () => {
    vi.stubGlobal("innerWidth", 1000);
    vi.stubGlobal("innerHeight", 800);
    const { floating, at, want } = setup(400);
    want.height = 380;
    fire();
    at.top = 600;
    fire();
    // 380 tall fits above 600 (room 584), not below (144): it flips above.
    expect(floating.style.top).toBe(`${600 - 8 - 380}px`);
  });

  // Mutation that turns it red: drop the window size from the placement key.
  it("chooses afresh when the window is resized", () => {
    vi.stubGlobal("innerWidth", 1000);
    vi.stubGlobal("innerHeight", 500);
    const { floating } = setup(400);
    // Below holds 52 px: too little for 100, so it opens above.
    expect(floating.style.top).toBe(`${400 - 8 - 100}px`);
    vi.stubGlobal("innerHeight", 900);
    window.dispatchEvent(new Event("resize"));
    expect(floating.style.top).toBe("448px");
  });

  // Mutation that turns it red: drop `floating.style.maxHeight = ""` from the
  // effect cleanup.
  it("clears its height cap when it closes", () => {
    vi.stubGlobal("innerWidth", 1000);
    vi.stubGlobal("innerHeight", 800);
    const { floating, want, hook } = setup(400);
    want.height = 380;
    fire();
    hook.unmount();
    expect(floating.style.maxHeight).toBe("");
  });
});
