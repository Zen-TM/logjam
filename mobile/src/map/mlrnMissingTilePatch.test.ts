// NSW's vector service holds no tile where the parent says it all, and answers
// 204 or one particular 500. MapLibre Native draws a 204 as an empty tile over
// the parent, so the patched MLRN interceptor answers 410 instead: an error
// keeps the parent drawn, and this one is not retried. MLRN's Android code is
// built from source, so the installed file is what ships.
import { NSW_MISSING_TILE_BODY, NSW_STYLE } from "@logjam/shared";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const modules = join(
  __dirname,
  "../../node_modules/@maplibre/maplibre-react-native/android/src/main/java/org/maplibre/reactnative/modules",
);
const source = (name: string) => readFileSync(join(modules, name), "utf8");

describe("MLRN missing-tile patch", () => {
  // Red if the patch is dropped, NSW's tile address moves, or the answers it
  // takes for "no tile" stop matching shared's `isNswTileMissing`.
  it("turns NSW's missing tiles into an error that keeps the parent", () => {
    const interceptor = source("TransformRequestInterceptor.kt");
    const [prefix] =
      NSW_STYLE.sources[NSW_STYLE.sourceId]!.tiles[0]!.split("{z}");
    expect(interceptor).toContain(`NSW_TILES = "${prefix}"`);
    expect(interceptor).toContain(
      `NSW_MISSING_BODY = ${JSON.stringify(NSW_MISSING_TILE_BODY)}`,
    );
    expect(interceptor).toContain("response.code == 204");
    expect(interceptor).toContain("response.code == 500");
    expect(interceptor).toContain(".code(410)");
    // The server's 304 is one OkHttp cannot read as it stands.
    expect(interceptor).toContain("response.code == 304");
    // Or each revalidation leaks the unzipper OkHttp wrapped the body in.
    expect(interceptor).toContain("response.body?.close()");
  });

  // Stock MLRN installs its interceptor only once a transform is added, which
  // a guest never does. Red if the module stops installing it as it starts, or
  // React Native is left to start it only when JavaScript asks for it.
  it("installs the interceptor when the module starts", () => {
    expect(source("MLRNTransformRequestModule.kt")).toMatch(
      /override fun initialize\(\) \{[^}]*?runOnUiQueueThread \{ ensureInterceptorAdded\(\) \}/s,
    );
    expect(source("../MLRNPackage.kt")).toMatch(
      /MLRNTransformRequestModule\.NAME,\s+canOverrideExistingModule = false,[^)]*?needsEagerInit = true/,
    );
  });
});
