// The screens' wiring of the sharpened areas, read as text: neither screen
// has a render test, and each line here holds a fix the pure helpers'
// tests can't see dropped (sharpenedClips.test.ts, sharpenedAreaStore.test.ts).
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "..");
const read = (file: string) => readFileSync(join(SRC, file), "utf8");

describe("the save screen", () => {
  const source = read("map/RegionDownloadScreen.tsx");

  // Mutation: drop the effect, and an area new since the map loaded its list
  // is cut into the save but never drawn or read offline.
  it("keeps the list it cuts from", () => {
    expect(source).toMatch(
      /useEffect\(\(\) => \{[\s\S]{0,120}rememberSharpenedAreas\(sharpenedAreas, areasEpoch\)/,
    );
  });

  // Mutation: drop the `overlays.data && loadsAreas` gate, and the empty list
  // the screen starts with drops the map's transforms, which the map does not
  // serve again: its sharpened areas draw nothing for the rest of the session.
  it("serves the sharpened areas only once its list has loaded", () => {
    expect(source).toMatch(
      /if \(overlays\.data && loadsAreas\)\s*serveSharpenedArchives\(sharpenedAreas, areasEpoch\);/,
    );
    expect(source.match(/serveSharpenedArchives\(/g)).toHaveLength(1);
  });

  // Mutations: build `canDownload` without the gate, or hard-code the gate's
  // connectivity, and a signed-in save goes ahead online without the areas
  // and without a word.
  it("lets Save go ahead only as the gate says, from the live connectivity", () => {
    expect(source).toMatch(/const online = useConnectivity\(\) === "online";/);
    expect(source).toMatch(/saveGate\(lists\.state, online\)/);
    expect(source).toMatch(/const canDownload =[^;]*gate\.canSave/);
  });

  // Mutation: leave the LiDAR index out of what Save waits for, or cut no
  // block clips, and a save keeps only the 5 m heights without a word.
  it("waits for the LiDAR index, and cuts the blocks it lists", () => {
    expect(source).toMatch(/const lidarState = areasForSave\(true, lidar\);/);
    expect(source).toMatch(
      /const lists = listsForSave\(areasState, lidarState\);/,
    );
    expect(source).toMatch(/\.\.\.blockClipSpecs\(/);
  });

  // Mutation: let the tap read its own connectivity (`isConnected`), and on
  // Wi-Fi with no internet Save is enabled, no alert shows, and the save
  // queues with no area list.
  it("asks for a connection at the tap by the gate's reading", () => {
    expect(source).toMatch(/if \(gate\.noConnection\)/);
    expect(source).not.toMatch(/isConnected === false/);
  });
});

describe("the map", () => {
  // Mutation: drop the subscription, and the map draws its saved area clips
  // from the list it loaded at mount, never the save screen's newer one.
  it("reads the kept area list again whenever it changes", () => {
    expect(read("map/MapScreen.tsx")).toMatch(
      /subscribeSharpenedAreas\(read\)/,
    );
  });
});

describe("the Terrain group", () => {
  // Mutation: resolve one of the three with plain `ctx` (a weak signal leaves
  // saved ground without it), or give land, fire or coverage a saved clip.
  it("draws the contours, slope and hillshade from a save, and no other layer", () => {
    const source = read("map/TerrainGroup.tsx");
    const memo = (layer: string) => {
      const start = source.indexOf(`const ${layer}Resolved = useMemo(`);
      expect(start, layer).toBeGreaterThan(-1);
      return source.slice(start).split("\n  );")[0];
    };
    for (const layer of ["contours", "slope", "hillshade"])
      expect(memo(layer), layer).toContain(
        `savedTerrainCtx(ctx, "${layer}", ${layer}Clip)`,
      );
    for (const layer of ["land", "fire", "coverage"])
      expect(memo(layer), layer).not.toContain("savedTerrainCtx");
  });

  // Mutation: pass `viewportBbox` to the hillshade or slope source again
  // (`viewport: viewportBbox` and its dependency), and every pan online
  // routes the layer over the world tier and writes its TileJSONs again.
  it("re-resolves the hillshade and slope on a pan only offline", () => {
    const source = read("map/TerrainGroup.tsx");
    expect(source).toContain(
      'const terrainViewport = connectivity === "online" ? null : viewportBbox;',
    );
    for (const layer of ["hillshade", "slope"]) {
      const start = source.indexOf(`const ${layer}Resolved = useMemo(`);
      expect(start, layer).toBeGreaterThan(-1);
      const memo = source.slice(start).split("\n  );")[0];
      expect(memo, layer).toContain("viewport: terrainViewport,");
      expect(memo.match(/terrainViewport/g), layer).toHaveLength(2);
      expect(memo, layer).not.toContain("viewportBbox");
    }
  });
});
