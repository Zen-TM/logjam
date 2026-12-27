import { expect, type Page } from "@playwright/test";
import type { Map as MapLibreMap, MapGeoJSONFeature } from "maplibre-gl";

// Pressing a pin or a line on the map from a spec. The map is a canvas, so the
// press lands where the map says the thing is drawn; the app keeps no handle on
// the map for tests, so it is found through React.

/** What `loaded` leaves on the page. */
type Mapped = Window & { __map: MapLibreMap };

/** The map and the one thing it draws under a name, found through React: the
 *  app keeps no handle on the map for tests, and a canvas has no elements. */
export async function loadedMap(page: Page) {
  await page.goto("/");
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByRole("button", { name: "Zoom in" })).toBeEnabled();
  await page.evaluate(() => {
    const el = document.querySelector(".maplibregl-map")!.parentElement!;
    const key = Object.keys(el).find((k) => k.startsWith("__reactFiber"))!;
    type Fiber = {
      memoizedState: {
        memoizedState: { current?: MapLibreMap } | null;
        next: Fiber["memoizedState"];
      } | null;
      return: Fiber | null;
    };
    let fiber = (el as unknown as Record<string, Fiber>)[key] as Fiber | null;
    while (fiber) {
      for (let hook = fiber.memoizedState; hook; hook = hook.next) {
        const ref = hook.memoizedState;
        if (ref?.current?.queryRenderedFeatures) {
          (window as unknown as Mapped).__map = ref.current;
          return;
        }
      }
      fiber = fiber.return;
    }
    throw new Error("no map");
  });
}

export const mapSettled = (page: Page) =>
  page.waitForFunction(() => {
    const map = (window as unknown as Mapped).__map;
    return map.loaded() && !map.isMoving();
  });

/** Put what the layer draws under `name` at `y` (px down the viewport), at a
 *  zoom where it can be pressed, and say where on the page that is. A pin is
 *  pressed on its dot; a line at its middle vertex. */
export async function bring(
  page: Page,
  layers: string[],
  name: string | null,
  y: number,
) {
  // The feature drawn under the name, and where on it to press: a pin's own
  // spot, or a vertex of a line with no pin within a finger's reach.
  const pick = () =>
    page.evaluate(
      ([layers, name]) => {
        const map = (window as unknown as Mapped).__map;
        const found = map
          .queryRenderedFeatures({
            layers: layers.filter((l) => map.getLayer(l)),
          })
          .filter(
            (f: MapGeoJSONFeature) =>
              name === null || f.properties.name === name,
          );
        if (found.length === 0) return null;
        const g = found[0].geometry;
        if (g.type === "Point") return g.coordinates as [number, number];
        const pins = ["place-hit", "shared-place-hit"].filter((l) =>
          map.getLayer(l),
        );
        const clear = (c: [number, number]) => {
          const p = map.project(c);
          return (
            map.queryRenderedFeatures(
              [
                [p.x - 30, p.y - 30],
                [p.x + 30, p.y + 30],
              ],
              { layers: pins },
            ).length === 0
          );
        };
        // A recording with a gap in it is drawn in several parts.
        const all = found.flatMap((f: MapGeoJSONFeature) =>
          f.geometry.type === "MultiLineString"
            ? f.geometry.coordinates.flat()
            : (f.geometry as GeoJSON.LineString).coordinates,
        );
        const middle = all[Math.floor(all.length / 2)];
        return (all.find(clear) ?? middle) as [number, number];
      },
      [layers, name] as const,
    );
  let at: [number, number] | null = null;
  await expect
    .poll(async () => (at = await pick()), { message: `${name} is drawn` })
    .not.toBeNull();
  // At a zoom where lines are apart, then look again: a line is clipped to
  // the tiles in view.
  await page.evaluate(([lng, lat]) => {
    const map = (window as unknown as Mapped).__map;
    map.jumpTo({ center: [lng, lat], zoom: Math.max(map.getZoom(), 12) });
  }, at!);
  await mapSettled(page);
  at = (await pick()) ?? at;
  return page.evaluate(
    ([lng, lat, y]) => {
      const map = (window as unknown as Mapped).__map;
      map.jumpTo({ center: [lng, lat] });
      const p = map.project([lng, lat]);
      map.panBy([0, p.y - y], { animate: false });
      const rect = map.getContainer().getBoundingClientRect();
      const q = map.project([lng, lat]);
      return { x: rect.left + q.x, y: rect.top + q.y, lng, lat };
    },
    [at![0], at![1], y] as const,
  );
}

/** Where the point sits now, in page pixels. */
export async function whereIs(page: Page, lng: number, lat: number) {
  await mapSettled(page);
  return page.evaluate(
    ([lng, lat]) => {
      const map = (window as unknown as Mapped).__map;
      const rect = map.getContainer().getBoundingClientRect();
      const q = map.project([lng, lat]);
      return { x: rect.left + q.x, y: rect.top + q.y };
    },
    [lng, lat] as const,
  );
}

/** A way is found on the map only where it is drawn, so open its page once to
 *  fit the map to it, then come back to the Map. */
export async function fitWay(page: Page, name: string) {
  await page.getByRole("button", { name: "Ways", exact: true }).click();
  await page
    .locator("[data-way-key]")
    .filter({ hasText: name })
    .first()
    .locator("[data-row-open]")
    .click();
  await mapSettled(page);
  await page.getByRole("button", { name: "Map", exact: true }).click();
  await expect(page.locator("#panel")).toHaveCount(0);
}

/** A place is drawn only where the map is, so open its page once to fly there,
 *  then come back to the Map. */
export async function fitPlace(page: Page, name: string) {
  await page.getByRole("button", { name: "Places", exact: true }).click();
  await page
    .locator("[data-place-id]")
    .filter({ hasText: name })
    .first()
    .locator("[data-row-open]")
    .click();
  await mapSettled(page);
  await page.getByRole("button", { name: "Map", exact: true }).click();
  await expect(page.locator("#panel")).toHaveCount(0);
}
