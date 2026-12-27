// react-native-screens detaches the map's native view when a screen is pushed
// over it (a place, the offline-map framing screen) and re-attaches it on pop.
// The MapLibre SurfaceView then gets a fresh native renderer that draws one
// blank frame and waits for the map to ask for another. Nothing asks while no
// location fix, sync or gesture is running, so the map stayed blank until the
// user panned. `patches/@maplibre+maplibre-react-native+<version>.patch` asks
// for a repaint whenever the surface is created. Pixels can't be tested here
// and patch-package does not fail an install where postinstall never ran, so
// check the installed source itself. The repaint works around MapLibre Native,
// not MLRN: drop it and this test with #1305.
// Red when the patch is dropped or an MLRN upgrade loses it. To see it: delete
// the `surfaceView.holder.addCallback(...)` block from MLRNMapView.kt in
// node_modules and rerun this test.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

describe("MLRN re-attach patch", () => {
  it("repaints when the map's surface is created", () => {
    const source = readFileSync(
      join(
        __dirname,
        "../../node_modules/@maplibre/maplibre-react-native/android/src/main/java/org/maplibre/reactnative/components/mapview/MLRNMapView.kt",
      ),
      "utf8",
    );
    expect(
      source,
      "patches/@maplibre+maplibre-react-native+<version>.patch did not apply: an MLRN upgrade needs the patch re-made for the new version, or dropped if the upgrade repaints a re-attached map itself",
    ).toMatch(
      /surfaceView\.holder\.addCallback\([\s\S]*?override fun surfaceCreated\([^)]*\)\s*\{\s*if \(!destroyed\) mapLibreMap\?\.triggerRepaint\(\)/,
    );
  });
});
