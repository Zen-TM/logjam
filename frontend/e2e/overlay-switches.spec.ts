import { test, expect, type Page } from "./__fixtures__/test";
import type { Map as MapLibreMap } from "maplibre-gl";
import { SEED_NAMES } from "../../api/prisma/seedNames";
import { loadedMap } from "./__fixtures__/mapPress";

// The sub-switches under Places and Ways in the Layers popover: they change
// what the map draws, never a list, and a reload keeps them.
//
// Local only: it needs fake auth and a seeded API (frontend/AGENTS.md).
const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:5173";
test.skip(
  !baseURL.startsWith("http://localhost"),
  "needs the local fake-auth stack",
);
test.use({ viewport: { width: 1440, height: 900 } });

/** The names the map was handed for a source, whatever the zoom draws. */
const held = (page: Page, source: string) =>
  page.evaluate(
    (source) =>
      (
        (window as unknown as { __map: MapLibreMap }).__map
          .getSource(source)!
          .serialize() as { data: GeoJSON.FeatureCollection }
      ).data.features.map((f) => String(f.properties?.name)),
    source,
  );

async function openSub(page: Page, row: "places" | "ways") {
  await page.getByRole("button", { name: "Layers", exact: true }).click();
  const layers = page.getByRole("dialog", { name: "Map layers" });
  await layers.getByRole("radio", { name: /^Overlays/ }).click();
  await layers
    .getByRole("button", { name: `Choose which ${row} show` })
    .click();
  return page.getByRole("dialog", { name: new RegExp(`^${row}$`, "i") });
}

// Mutation: hand the map every place or route whatever the sub-switches say, or
// filter the list by them.
test("a sub-switch takes its kind off the map, not the list", async ({
  page,
}) => {
  await loadedMap(page);
  await expect
    .poll(() => held(page, "places"))
    .toContain(SEED_NAMES.grandCanyon);
  await expect
    .poll(async () => (await held(page, "routes")).length)
    .toBeGreaterThan(0);

  let layers = await openSub(page, "places");
  await layers.getByRole("switch", { name: "Show Canyon" }).click();
  await expect
    .poll(() => held(page, "places"))
    .not.toContain(SEED_NAMES.grandCanyon);
  await layers.getByRole("button", { name: "Close" }).click();

  layers = await openSub(page, "ways");
  for (const name of ["Show My routes", "Show Place routes"])
    await layers.getByRole("switch", { name }).click();
  await expect.poll(async () => (await held(page, "routes")).length).toBe(0);

  await page.reload();
  await page.getByRole("button", { name: "Places", exact: true }).click();
  await expect(
    page
      .locator("aside")
      .getByRole("button", { name: SEED_NAMES.grandCanyon, exact: true }),
  ).toBeVisible();
  layers = await openSub(page, "places");
  await expect(
    layers.getByRole("switch", { name: "Show Canyon" }),
  ).not.toBeChecked();
});
