import { test, expect, type Page } from "./__fixtures__/test";
import type { Map as MapLibreMap } from "maplibre-gl";
import { PLACE_POINTS_MIN_ZOOM } from "@logjam/shared";
import { SEED_NAMES } from "../../api/prisma/seedNames";
import { bring, loadedMap, mapSettled } from "./__fixtures__/mapPress";

// A place's points: added, edited and reordered on its page, and drawn on the
// map from PLACE_POINTS_MIN_ZOOM. The writing case uses the seed's place with
// no points and ends by taking its own away.
//
// Local only: it needs fake auth and a seeded API (frontend/AGENTS.md).
const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:5173";
test.skip(
  !baseURL.startsWith("http://localhost"),
  "needs the local fake-auth stack",
);
test.use({ viewport: { width: 1440, height: 900 } });

async function openPlace(page: Page, name: string) {
  await page.getByRole("button", { name: "Places", exact: true }).click();
  const aside = page.locator("aside");
  await aside
    .locator("[data-place-id]")
    .filter({ hasText: name })
    .first()
    .locator("[data-row-open]")
    .click();
  await expect(aside.getByRole("heading", { level: 2, name })).toBeVisible();
  return aside;
}

// Mutation: send only the changed point, drop Move up, or close the form on a
// refused save.
test("an owner adds, edits, reorders and deletes points", async ({ page }) => {
  test.slow();
  await page.goto("/");
  const aside = await openPlace(page, SEED_NAMES.hiddenSlot);
  await expect(aside.getByText("No points yet.")).toBeVisible({
    timeout: 15_000,
  });
  const titles = aside.locator("[data-point-id] [data-row-open]");

  async function add(name: string, position: string) {
    await aside.getByRole("button", { name: "Add a point" }).click();
    const form = page.getByRole("dialog", { name: "Add a point" });
    await form.getByLabel("Name").fill(name);
    await form.getByLabel("Position").fill(position);
    await form.getByRole("button", { name: "Add", exact: true }).click();
    await expect(form).toHaveCount(0);
  }
  const verb = async (point: string, name: string) => {
    await aside
      .getByRole("button", { name: `Options for ${point}` })
      .press("Enter");
    await page.getByRole("menuitem", { name }).press("Enter");
  };

  try {
    await add("Made-up abseil", "-33.6, 150.3");

    // Select on map: the form stands aside for the press and comes back with it.
    await aside.getByRole("button", { name: "Add a point" }).click();
    const pick = page.getByRole("dialog", { name: "Add a point" });
    await pick.getByRole("button", { name: "Select on map" }).click();
    await expect(pick).toHaveCount(0);
    await page.locator("canvas.maplibregl-canvas").click();
    await expect(pick.getByLabel("Position")).toHaveValue(/^-33\./);
    await page.keyboard.press("Escape");
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Discard" })
      .click();

    // A refused save keeps what was typed.
    await aside.getByRole("button", { name: "Add a point" }).click();
    const form = page.getByRole("dialog", { name: "Add a point" });
    await form.getByLabel("Position").fill("-33.61, 150.31");
    await form.getByRole("button", { name: "Add", exact: true }).click();
    await expect(form.getByText("A point needs a name.")).toBeVisible();
    await expect(form.getByLabel("Position")).toHaveValue("-33.61, 150.31");
    await form.getByLabel("Name").fill("Made-up exit");
    await form.getByLabel("Note").fill("Made-up note.");
    await form.getByRole("button", { name: "Add", exact: true }).click();
    await expect(titles).toHaveText(["Made-up abseil", "Made-up exit"]);

    await verb("Made-up exit", "Move up");
    await expect(titles).toHaveText(["Made-up exit", "Made-up abseil"]);

    await verb("Made-up exit", "Edit point");
    const edit = page.getByRole("dialog", { name: "Edit point" });
    await edit.getByLabel("Name").fill("Made-up way out");
    await edit.getByRole("button", { name: "Save" }).click();
    await page.reload();
    await openPlace(page, SEED_NAMES.hiddenSlot);
    await expect(titles).toHaveText(["Made-up way out", "Made-up abseil"]);

    await verb("Made-up way out", "Delete point");
    await expect(titles).toHaveText(["Made-up abseil"]);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(titles).toHaveText(["Made-up way out", "Made-up abseil"]);
  } finally {
    await page.reload();
    await openPlace(page, SEED_NAMES.hiddenSlot);
    while (await titles.count()) {
      const name = (await titles.first().textContent())!;
      await verb(name, "Delete point");
      await expect(
        aside.getByRole("button", { name: `Options for ${name}` }),
      ).toHaveCount(0);
    }
  }
});

const drawn = (page: Page, layer: string) =>
  page.evaluate(
    (layer) =>
      (window as unknown as { __map: MapLibreMap }).__map.queryRenderedFeatures(
        { layers: [layer] },
      ).length,
    layer,
  );

/** Everything drawn from the points' source, whatever the layer. */
const fromPoints = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { __map: MapLibreMap }).__map
        .queryRenderedFeatures()
        .filter((f) => f.source === "place-points").length,
  );

/** The seed's first point of Grand Canyon, in the middle of the map. */
async function look(page: Page, zoom: number) {
  await page.evaluate((zoom) => {
    (window as unknown as { __map: MapLibreMap }).__map.jumpTo({
      center: [150.3186, -33.6551],
      zoom,
    });
  }, zoom);
  await mapSettled(page);
}

// Mutation: drop the layers' minzoom, or have a point's press open the place
// without lighting its row.
test("points show from the zoom only, open place or not, and open it", async ({
  page,
}) => {
  await loadedMap(page);
  await look(page, PLACE_POINTS_MIN_ZOOM - 0.2);
  await expect.poll(() => drawn(page, "place-points")).toBe(0);
  await look(page, PLACE_POINTS_MIN_ZOOM + 0.2);
  await expect.poll(() => drawn(page, "place-points")).toBeGreaterThan(0);

  await look(page, PLACE_POINTS_MIN_ZOOM + 2);
  const box = (await page.locator("canvas.maplibregl-canvas").boundingBox())!;
  await expect.poll(() => drawn(page, "place-points")).toBeGreaterThan(0);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  const aside = page.locator("aside");
  await expect(
    aside.getByRole("heading", { level: 2, name: SEED_NAMES.grandCanyon }),
  ).toBeVisible();
  await expect(
    aside.locator("[data-point-id]").filter({ hasText: "Abseil 1" }),
  ).toHaveAttribute("data-selected", "true");
  // The press on a point put its place in focus.
  await expect.poll(() => ringed(page)).not.toBe("");

  // The place is open now, and that changes nothing.
  await look(page, PLACE_POINTS_MIN_ZOOM - 2);
  await expect.poll(() => fromPoints(page)).toBe(0);
});

// A phone's "Show on map" keeps the place's page on the stack under the map.
// Mutation: show the open place's points at any zoom.
test("no point outlives the zoom after Show on map on a phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loadedMap(page);
  await openPlace(page, SEED_NAMES.grandCanyon);
  await page.getByRole("button", { name: "Show on map" }).click();
  await look(page, PLACE_POINTS_MIN_ZOOM + 1);
  await expect.poll(() => fromPoints(page)).toBeGreaterThan(0);
  await look(page, PLACE_POINTS_MIN_ZOOM - 2);
  await expect.poll(() => fromPoints(page)).toBe(0);
});

// Mutation: give the section its edit controls on a place a friend shared.
test("a place a friend shared lists its points read only", async ({ page }) => {
  await page.route(/\/places\/shared(\?.*)?$/, async (route) => {
    const response = await route.fetch();
    const [first, ...rest] = await response.json();
    await route.fulfill({
      response,
      json: [
        {
          ...first,
          points: [
            {
              id: "00000000-0000-4000-8000-000000000001",
              name: "Made-up shared point",
              latitude: first.latitude,
              longitude: first.longitude,
            },
          ],
        },
        ...rest,
      ],
    });
  });
  await page.goto("/");
  const shared = await page
    .waitForResponse(/\/places\/shared/)
    .then((response) => response.json());
  const aside = await openPlace(page, shared[0].name);
  await expect(
    aside.getByRole("button", { name: "Made-up shared point" }),
  ).toBeVisible();
  await expect(aside.getByRole("button", { name: "Add a point" })).toHaveCount(
    0,
  );
  await expect(
    aside.getByRole("button", { name: "Options for Made-up shared point" }),
  ).toHaveCount(0);
});

/** The id the focused pin's ring is filtered to, "" with nothing in focus. */
const ringed = (page: Page) =>
  page.evaluate(
    () =>
      (
        (window as unknown as { __map: MapLibreMap }).__map.getFilter(
          "place-focus-line",
        ) as unknown as [string, unknown, string]
      )[2],
  );

/** The names the points' labels are drawing. */
const pointNames = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { __map: MapLibreMap }).__map.queryRenderedFeatures(
        { layers: ["place-points-labels"] },
      ).length,
  );

// Mutation: clear the focus as its panel closes, keep it through a press on
// empty map, or leave a press on a pin out of it.
for (const [device, viewport] of [
  ["desktop", { width: 1440, height: 900 }],
  ["phone", { width: 390, height: 844 }],
] as const)
  test(`a pressed pin stays in focus until empty map is pressed, ${device}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await loadedMap(page);
    await expect.poll(() => ringed(page)).toBe("");
    const at = await bring(
      page,
      ["place-circles"],
      SEED_NAMES.grandCanyon,
      viewport.height / 3,
    );
    await page.mouse.click(at.x, at.y);
    await expect.poll(() => ringed(page)).not.toBe("");
    const focused = await ringed(page);

    // A phone's sheet, a desktop's page: closing either keeps the focus.
    await page.getByRole("button", { name: "Close" }).first().click();
    await expect.poll(() => ringed(page)).toBe(focused);
    await look(page, PLACE_POINTS_MIN_ZOOM + 1);
    await expect.poll(() => ringed(page)).toBe(focused);
    await expect.poll(() => pointNames(page)).toBeGreaterThan(0);

    // Empty map: well clear of every pin, point, line and control.
    await look(page, PLACE_POINTS_MIN_ZOOM + 3);
    const empty = [viewport.width * 0.6, viewport.height * 0.25] as const;
    // A press that is a tool's leaves the focus alone.
    await page.getByRole("button", { name: "Tools", exact: true }).click();
    await page.getByRole("button", { name: "Measure distance" }).click();
    await page.mouse.click(...empty);
    await expect.poll(() => ringed(page)).toBe(focused);
    await page.getByRole("button", { name: "Close" }).first().click();
    await page.mouse.click(...empty);
    await expect.poll(() => ringed(page)).toBe("");
    await expect(page.getByRole("dialog")).toBeVisible();
  });
