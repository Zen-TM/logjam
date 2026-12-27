import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { onPointPicker } from "./pickerTabLock";

const tabs = (index: number, ...routes: object[]) => ({ index, routes });
const stack = (...names: string[]) => ({
  state: { index: names.length - 1, routes: names.map((name) => ({ name })) },
});

describe("the tab bar while a point is being picked", () => {
  // Mutation: return false from `onPointPicker`, read `routes[0]` for the
  // focused tab or page, or take the `preventDefault` out of AppShell's
  // `tabPress`, and a tab press on the picker pops the stack with the form on it.
  it("knows when the focused page is a point picker", () => {
    expect(
      onPointPicker(
        tabs(1, stack("MapView"), stack("PlaceList", "PlacePickPoint")),
      ),
    ).toBe(true);
    expect(
      onPointPicker(
        tabs(0, stack("MapView"), stack("PlaceList", "PlacePickPoint")),
      ),
    ).toBe(false);
    expect(onPointPicker(tabs(0, stack("PlaceList", "PlacePickArea")))).toBe(
      false,
    );
    expect(onPointPicker(tabs(0, {}))).toBe(false);
  });

  it("is refused by the tab bar", () => {
    const shell = readFileSync(join(__dirname, "../AppShell.tsx"), "utf8");
    expect(shell.replace(/\s+/g, "")).toContain(
      "if(onPointPicker(navigation.getState())){event.preventDefault();",
    );
  });
});
