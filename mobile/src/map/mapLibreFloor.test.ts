import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import appConfig from "../../app.config";

// Below 13.3.0 the Vulkan backend loses its device on resume and aborts
// Logjam GPS; below 13.8.0 the hillshade steps a whole pixel at a time while
// the map pans, out of step with the other layers (maplibre-native#4688). The
// pin lives in mobile/app.json, which cannot carry a comment,
// so the floor is held here, on the resolved config.
describe("MapLibre native SDK floor", () => {
  const appJson = JSON.parse(
    readFileSync(join(__dirname, "../../app.json"), "utf8"),
  ) as { expo: Record<string, unknown> };
  const resolved = appConfig({
    config: appJson.expo,
  } as Parameters<typeof appConfig>[0]);
  const plugin = (resolved.plugins ?? []).find(
    (
      p,
    ): p is [
      string,
      { android: { nativeVariant: string; nativeVersion: string } },
    ] => Array.isArray(p) && p[0] === "@maplibre/maplibre-react-native",
  );

  it("runs Vulkan on 13.8.0 or later", () => {
    const [major, minor] = (plugin?.[1].android.nativeVersion ?? "0.0")
      .split(".")
      .map(Number);
    expect(
      plugin?.[1].android.nativeVariant,
      "keep the Vulkan backend: OpenGL renders no labels on emulators; retest labels on an emulator and a phone before changing it",
    ).toBe("vulkan");
    expect(
      major > 13 || (major === 13 && minor >= 8),
      "MapLibre's android.nativeVersion in mobile/app.json must stay at 13.8.0 or later: below 13.3.0 Vulkan loses its device on resume and Logjam GPS aborts, below 13.8.0 the hillshade jitters during a pan",
    ).toBe(true);
  });
});
