import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBackLayers, useBackLayer, type BackLevel } from "./backLayers";

// jsdom's history is the real thing: pushState, go and popstate, with the
// traversal queued as a browser does it.
const settle = () => new Promise((resolve) => setTimeout(resolve, 40));
const depth = () =>
  (history.state as { logjamDepth?: number } | null)?.logjamDepth ?? 0;

let layers = createBackLayers();

async function unwind() {
  layers.dispose();
  const back = depth();
  if (back > 0) {
    history.go(-back);
    await settle();
  }
}

beforeEach(async () => {
  await unwind();
  layers = createBackLayers();
  layers.attach();
});
afterEach(async () => {
  cleanup();
  await unwind();
  vi.unstubAllGlobals();
});

describe("a layer", () => {
  it("adds one history entry while open, and takes it back on a UI close", async () => {
    const before = history.length;
    const release = layers.register("sheet", () => {});
    await settle();
    expect(history.length).toBe(before + 1);
    expect(depth()).toBe(1);

    release();
    await settle();
    expect(depth()).toBe(0);
  });

  it("is undone by Back, and the entry is not pushed again once it closes", async () => {
    let release = () => {};
    const onBack = vi.fn(() => release());
    release = layers.register("sheet", onBack);
    await settle();

    history.back();
    await settle();
    expect(onBack).toHaveBeenCalledOnce();
    expect(depth()).toBe(0);
    const length = history.length;
    await settle();
    expect(history.length).toBe(length);
  });

  // Mutation: drop the `setTimeout(reconcile, 0)` after a popstate, so a layer
  // that declined Back keeps no entry and the next Back leaves the page.
  it("that declines Back (a kept discard confirm) gets its entry back", async () => {
    const onBack = vi.fn();
    layers.register("overlay", onBack);
    await settle();

    history.back();
    await settle();
    expect(onBack).toHaveBeenCalledOnce();
    expect(depth()).toBe(1);

    history.back();
    await settle();
    expect(onBack).toHaveBeenCalledTimes(2);
  });

  // Mutation: drop the `going` branch of `onPopState`. The popstate of a close
  // the UI made is then taken for Back and undoes the layer under it.
  it("closed by the UI is not a Back for the layer under it", async () => {
    const under = vi.fn();
    layers.register("page", under);
    const release = layers.register("sheet", () => {});
    await settle();
    expect(depth()).toBe(2);

    release();
    await settle();
    expect(under).not.toHaveBeenCalled();
    expect(depth()).toBe(1);
  });

  it("closed together with others crosses its entries in one step", async () => {
    const under = vi.fn();
    layers.register("page", under);
    const a = layers.register("sheet", () => {});
    const b = layers.register("overlay", () => {});
    await settle();
    expect(depth()).toBe(3);

    a();
    b();
    await settle();
    expect(under).not.toHaveBeenCalled();
    expect(depth()).toBe(1);
  });

  // Mutation: reconcile on every register and release instead of once per
  // microtask. A page swapped for another then goes back and pushes again.
  it("swapped for another in one commit nets to nothing", async () => {
    const first = layers.register("page", () => {});
    await settle();
    const length = history.length;
    const go = vi.spyOn(history, "go");
    const push = vi.spyOn(history, "pushState");

    first();
    layers.register("page", () => {});
    await settle();
    expect(go).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    expect(history.length).toBe(length);
  });

  // Mutation: call the top layer on any popstate (`depth !== from` for
  // `depth < from` in `onPopState`), or drop the reconcile after one.
  it("is not undone by Forward, which is put back instead", async () => {
    const under = vi.fn();
    layers.register("page", under);
    const release = layers.register("sheet", () => {});
    await settle();
    // A UI close leaves the sheet's entry ahead of us, to go Forward to.
    release();
    await settle();
    expect(depth()).toBe(1);

    const seen: number[] = [];
    const record = (event: PopStateEvent) =>
      seen.push(
        (event.state as { logjamDepth?: number } | null)?.logjamDepth ?? 0,
      );
    window.addEventListener("popstate", record);
    history.forward();
    await settle();
    window.removeEventListener("popstate", record);

    expect(seen[0]).toBe(2);
    expect(under).not.toHaveBeenCalled();
    expect(depth()).toBe(1);
  });

  // Mutation: drop the reset in the `goingTimer` callback. A go that fires no
  // popstate (no history before us) is then asked for again every 500 ms.
  it("asks for a go that landed nowhere once, and counts from what is there", async () => {
    const go = vi.spyOn(history, "go").mockImplementation(() => {});
    const release = layers.register("sheet", () => {});
    await settle();
    expect(depth()).toBe(1);
    release();
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(go).toHaveBeenCalledTimes(1);
    expect(history.state).toBeNull();
    go.mockRestore();
  });
});

describe("which layer Back undoes", () => {
  // Mutation: drop the `RANK` term from `above`, and registration order alone
  // puts a page's Hero under the page, which React registers after it.
  it("is the highest level, whatever order they registered in", async () => {
    const called: BackLevel[] = [];
    const as = (level: BackLevel) => () => called.push(level);
    layers.register("view", as("view"));
    layers.register("mapMode", as("mapMode"));
    layers.register("page", as("page"));
    layers.register("sheet", as("sheet"));
    await settle();

    history.back();
    await settle();
    expect(called).toEqual(["mapMode"]);
  });

  it("is the later of two at one level", async () => {
    const called: string[] = [];
    layers.register("overlay", () => called.push("dialog"));
    layers.register("overlay", () => called.push("confirm"));
    await settle();
    history.back();
    await settle();
    expect(called).toEqual(["confirm"]);
  });
});

describe("a reload", () => {
  // Mutation: skip the stale-depth check in `attach`.
  it("unwinds the entries the old page left", async () => {
    history.pushState({ logjamDepth: 1 }, "");
    history.pushState({ logjamDepth: 2 }, "");
    expect(depth()).toBe(2);

    layers.dispose();
    layers = createBackLayers();
    layers.attach();
    await settle();
    expect(depth()).toBe(0);
  });
});

describe("useBackLayer", () => {
  // The hook talks to the app's own registry; this file's is put away.
  beforeEach(() => layers.dispose());
  const phone = (narrow: boolean) =>
    vi.stubGlobal("matchMedia", (query: string) => ({
      media: query,
      matches: query.includes("max-width") ? narrow : false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
  function Layer({ onBack }: { onBack: () => void }) {
    useBackLayer(true, "sheet", onBack);
    return <p>open</p>;
  }

  // Mutation: drop the `narrow` test, and a desk gets entries too.
  it("registers nothing at desk width", async () => {
    phone(false);
    const length = history.length;
    render(<Layer onBack={() => {}} />);
    await settle();
    expect(screen.getByText("open")).toBeTruthy();
    expect(history.length).toBe(length);
    expect(depth()).toBe(0);
  });

  it("registers one entry at phone width and Back calls it", async () => {
    phone(true);
    const onBack = vi.fn();
    const view = render(<Layer onBack={onBack} />);
    await settle();
    expect(depth()).toBe(1);

    history.back();
    await settle();
    expect(onBack).toHaveBeenCalledOnce();
    view.unmount();
  });
});
