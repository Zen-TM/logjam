// The archives a GeoPDF reads its Terrain layers and vector basemap from: those of the region its
// sheet is in. Imports only `@logjam/shared`, so the dialog can ask the same
// question as the renderer without loading the render code.
import {
  contourClaim,
  contourSpecOf,
  layerIn,
  REGIONS,
  regionInView,
  vectorIn,
  WORLD,
  type LandArchive,
  type ContourSpec,
  type LonLatBox,
  type Region,
  type TerrainArchive,
  type TileLayer,
  type TileRange,
  type VectorArchive,
  worldFillCredit,
} from "@logjam/shared";

/** A member is null where the region has no such archive: the layer is not available here. */
export type SheetTerrain = {
  /** What a hillshade is shaded from: the region's heights archive, or the world's public tiles. */
  heights: TileLayer | null;
  slope: TerrainArchive | null;
  contours: TerrainArchive | null;
  /** How the contour archive's lines read: major on a multiple of `majorEvery`, labelled in `unit`. */
  contourSpec: ContourSpec;
  /**
   * The world's contours, printed past the region's claim (`contourClaim`) with
   * lines read by their own spec; null where the sheet's contours are one
   * archive's (no region, or no world contours, as in prod).
   */
  worldContours: {
    archive: TerrainArchive;
    spec: ContourSpec;
    claim: readonly TileRange[];
  } | null;
  land: LandArchive | null;
  /** The archive the vector basemap is drawn from; null where the region has none. */
  vector: VectorArchive | null;
  /**
   * The credit of the heights every derived layer is cut from, which a print
   * carries for each of them; null with no region.
   */
  credit: string | null;
  /**
   * The credit of the world's heights, which the region's archives hold past
   * the region's own data (`worldFillCredit`): null where the world declares
   * none, as prod's does, and with no region. A print names it beside `credit`
   * for the layers shaded from those archives.
   */
  worldCredit: string | null;
  /** Whether the region's slope archive is declared filled, so `worldCredit` names the slope too. */
  slopeFilled: boolean;
  /** Whether the region's contour archive is declared filled, so `worldCredit` names its lines too. */
  contoursFilled: boolean;
};

/**
 * What the region `regionInView` picks for the sheet's box has to draw:
 * the one at its centre, else the first the sheet touches, whichever world
 * copy the box was picked in.
 * ponytail: a sheet over two regions prints all its contours, hillshade, slope
 * and land from that one, so a sheet straddling a border draws the far side
 * from the wrong archives or none. Upgrade: plan the reads of each region in
 * `regionsTouching(box)` and draw each over its own part of the sheet.
 * Guard: sheetTerrain.test.ts ("takes all its Terrain from the one region at
 * its centre, though another touches the sheet"). ADR 0051 records it as the
 * exception to its rule for a printed box.
 */
export function sheetTerrain(
  extent: LonLatBox,
  regions: readonly Region[] = REGIONS,
  world: Region = WORLD,
): SheetTerrain {
  const region = regionInView(extent, regions, world);
  const claim = contourClaim(region, world);
  return {
    heights: layerIn(region, "hillshade"),
    slope: layerIn(region, "slope"),
    contours: layerIn(region, "contours"),
    contourSpec: contourSpecOf(region),
    worldContours: claim && {
      archive: layerIn(world, "contours")!,
      spec: world.contourSpec,
      claim,
    },
    land: layerIn(region, "land"),
    vector: vectorIn(region),
    credit: layerIn(region, "heights")?.credit ?? null,
    worldCredit: worldFillCredit(region, world)?.credit ?? null,
    slopeFilled: worldFillCredit(region, world, "slope") !== null,
    contoursFilled: worldFillCredit(region, world, "contours") !== null,
  };
}
