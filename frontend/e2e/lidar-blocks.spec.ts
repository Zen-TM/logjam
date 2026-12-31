import { readFileSync } from "node:fs";
import { expect, test, type Page } from "./__fixtures__/test";
import { stubMaster } from "./__fixtures__/stubMaster";

// Logjam Web reads the public LiDAR index and draws a block's ground from the
// block's own archive. Local dev only: it needs the fake-auth server.
test.skip(
  !(process.env.E2E_BASE_URL ?? "http://localhost:5173").startsWith(
    "http://localhost",
  ),
  "needs the fake-auth dev server",
);

const index = readFileSync(
  new URL("../../shared/src/__fixtures__/lidar-index.json", import.meta.url),
  "utf8",
);
// The middle of the fixture's block 3758/2455, deep enough to be routed.
const VIEW = { lat: -33.69, lng: 150.33, zoom: 16, bearing: 0, pitch: 0 };

/** Opens the map over the block with the hillshade on, listing what it asks
 *  under `master/`. */
async function open(page: Page, served: boolean) {
  const asked: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/master/")) asked.push(path);
  });
  await stubMaster(page);
  if (served)
    await page.route("**/master/lidar/v1/index.json", (route) =>
      route.fulfill({ contentType: "application/json", body: index }),
    );
  await page.addInitScript((view) => {
    localStorage.setItem("logjam.mapView", view);
    localStorage.setItem("logjam.terrainLayers", '{"hillshade":true}');
  }, JSON.stringify(VIEW));
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Zoom in" })).toBeEnabled({
    timeout: 30_000,
  });
  return asked;
}

// Mutation: hand `terrainEntries` and `setRoutedAreas` the user's areas alone
// in App.tsx, and no block is asked for.
test("draws a listed block's ground from the block", async ({ page }) => {
  const asked = await open(page, true);
  await expect
    .poll(() => asked, { timeout: 30_000 })
    .toContain("/master/lidar/v1/3758-2455-9f8e7d6c/heights.pmtiles");
});

test("draws the statewide hillshade where there is no index", async ({
  page,
}) => {
  const asked = await open(page, false);
  await expect
    .poll(() => asked, { timeout: 30_000 })
    .toContain("/master/dem/nsw-5m.pmtiles");
  expect(asked).toContain("/master/lidar/v1/index.json");
  expect(asked.filter((p) => p.endsWith("/heights.pmtiles"))).toEqual([]);
});
