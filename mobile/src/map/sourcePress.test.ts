import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { NativeSyntheticEvent } from "react-native";

import { stopSourcePress } from "./sourcePress";

describe("stopSourcePress", () => {
  it("stops the tap reaching the map's own handler", () => {
    // Without the call, the map opens its "This point" sheet on top of whatever
    // the source selected.
    const stopPropagation = vi.fn();
    stopSourcePress({
      stopPropagation,
    } as unknown as NativeSyntheticEvent<unknown>);
    expect(stopPropagation).toHaveBeenCalledOnce();
  });
});

describe("a press on a view drawn on the map", () => {
  const read = (file: string) =>
    readFileSync(new URL(file, import.meta.url), "utf8");

  // Mutation: drop `stopSourcePress(event)` from either handler. The press then
  // reaches the map: the delete button adds a point under itself, and a handle
  // is selected again straight after a drop (`ANCHOR_DROP_SELECT_MS`).
  it("stops first on the delete button and on a point's handle", () => {
    expect(read("./MapScreen.tsx")).toMatch(
      /id="anchor-delete"[^>]*onPress=\{\(event\) => \{\s*stopSourcePress\(event\);\s*removeSelectedAnchor\(\);/,
    );
    expect(read("./RouteDraftLayer.tsx")).toMatch(
      /onPress=\{\(event: NativeSyntheticEvent<ViewAnnotationEvent>\) => \{\s*stopSourcePress\(event\);/,
    );
  });
});
