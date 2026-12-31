import { test, expect, type Page } from "./__fixtures__/test";
import { SEED_NAMES } from "../../api/prisma/seedNames";
import { expectNavDimmed } from "./__fixtures__/navDimmed";

// While a map flow runs (a route being drawn, a pick, a frame, a box) the page
// nav is dimmed and does nothing (Logjam GPS's tab bar likewise refuses the
// other tabs while a route is edited, without dimming): one rule, `mapFlowActive` in App.tsx, for every flow and both nav forms.

const tools = (page: Page) =>
  page.getByRole("button", { name: "Tools", exact: true });
const tray = (page: Page) => page.getByRole("group", { name: "Tools" });
const nav = (page: Page) => page.getByRole("navigation", { name: "Pages" });

async function openMap(page: Page) {
  await page.goto("/");
  const canvas = page.locator("canvas.maplibregl-canvas");
  await expect(canvas).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: "Zoom in" })).toBeEnabled();
  return canvas;
}

// A made-up gauge in the stubbed public file (never fetched from prod here),
// with the layer on and the map open on it.
const GAUGE_NAME = "COLO R @ UPPER COLO";
// How the search box lists it (gaugeDisplayName), apart from the "Search
// locations for ..." row that repeats whatever was typed.
const GAUGE_OPTION = /^Colo River at Upper Colo/;
async function withGauge(page: Page) {
  const now = Math.floor(Date.now() / 1000);
  await page.route("**/master/gauges/v1/latest.json", (route) =>
    route.fulfill({
      json: {
        version: 1,
        generatedAt: new Date().toISOString(),
        coldSweptAt: new Date().toISOString(),
        attribution: "Made-up readings. Real data: WaterNSW.",
        gauges: [
          {
            id: "212290",
            name: GAUGE_NAME,
            lat: -33.8688,
            lon: 151.2093,
            hot: true,
            hasFlow: true,
            readings: [60, 40, 20, 0].map((m, i) => [
              now - m * 3600,
              1 + i / 10,
              40 + i,
            ]),
          },
        ],
      },
    }),
  );
  await page.addInitScript(() => {
    localStorage.setItem("logjam.showGauges", "true");
    localStorage.setItem(
      "logjam.mapView",
      JSON.stringify({
        lat: -33.8688,
        lng: 151.2093,
        zoom: 9,
        bearing: 0,
        pitch: 0,
      }),
    );
  });
}

// Picks the listed search result and arms Draw, in one page round trip: well
// inside the 1.2 s flight (separate round trips are not, on a loaded machine).
async function pickThenArmDraw(page: Page, option: RegExp) {
  await page.evaluate(
    async ({ source }) => {
      const press = (name: string, within: ParentNode = document) =>
        [...within.querySelectorAll("button")].find(
          (b) =>
            b.getAttribute("aria-label") === name || b.textContent === name,
        );
      const hit = [...document.querySelectorAll('[role="option"]')].find((o) =>
        new RegExp(source).test(o.textContent ?? ""),
      );
      if (!hit) throw new Error("the search result is not listed");
      hit.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      press("Tools")?.click();
      for (let i = 0; i < 60; i++) {
        const tray = document.querySelector(
          '[role="group"][aria-label="Tools"]',
        );
        const draw = tray && press("Draw a route", tray);
        if (draw) return draw.click();
        await new Promise((r) => requestAnimationFrame(r));
      }
      throw new Error("the Tools tray did not open");
    },
    { source: option.source },
  );
}

for (const [device, viewport] of [
  ["phone", { width: 390, height: 844 }],
  ["desk", { width: 1440, height: 900 }],
] as const) {
  test.describe(device, () => {
    test.use({ viewport });

    // Mutation: drop `drawingRoute` from `mapFlowActive`: a press on Places then
    // swaps the route tool for the page, and the points go without the confirm.
    test("a route being drawn keeps the nav dimmed and still: a press neither opens a page nor skips the discard confirm", async ({
      page,
    }) => {
      const canvas = await openMap(page);
      await tools(page).click();
      await tray(page).getByRole("button", { name: "Draw a route" }).click();
      const draw = page
        .locator("aside")
        .getByRole("heading", { level: 2, name: "New route" });
      await expect(draw).toBeVisible();
      await canvas.click({
        position: { x: device === "phone" ? 200 : 700, y: 300 },
      });
      await expectNavDimmed(page);

      // The nav is inert, so a real press cannot land; force it to be sure
      // nothing else listens.
      await nav(page)
        .getByRole("button", { name: "Places" })
        .click({ force: true });
      await expect(draw).toBeVisible();
      await expect(
        page.getByRole("complementary", { name: "Places" }),
      ).toHaveCount(0);
      await expect(page.getByRole("alertdialog")).toHaveCount(0);

      // Leaving the tool by its own way out still asks first, and the nav comes
      // back with it.
      await page.keyboard.press("Escape");
      const confirm = page.getByRole("alertdialog", {
        name: "Discard this route?",
      });
      await expect(confirm).toBeVisible();
      await confirm.getByRole("button", { name: "Discard" }).click();
      await expect(draw).toHaveCount(0);
      await expect(nav(page)).not.toHaveAttribute("inert");
    });

    // Mutation: pass App.tsx's `searchSelects` as `!planOnMap` alone (without
    // `&& !mapFlowActive`): the result opens its place page over the route
    // being drawn, and the draft's panel is replaced.
    test("a route being drawn: the search box flies to a result and opens no page", async ({
      page,
    }) => {
      const canvas = await openMap(page);
      await tools(page).click();
      await tray(page).getByRole("button", { name: "Draw a route" }).click();
      const draw = page
        .locator("aside")
        .getByRole("heading", { level: 2, name: "New route" });
      await expect(draw).toBeVisible();
      await canvas.click({
        position: { x: device === "phone" ? 200 : 700, y: 300 },
      });

      await page
        .getByLabel("Search places and locations")
        .fill(SEED_NAMES.hiddenSlot);
      await page
        .getByRole("option", { name: new RegExp(SEED_NAMES.hiddenSlot) })
        .first()
        .click();
      // Past the 1.2 s flight, after which a phone's page would have opened.
      await page.waitForTimeout(2_500);
      await expect(draw).toBeVisible();
      // The place's page on a desk, its pin sheet on a phone: both are titled
      // by its name, which nothing else on the screen spells out.
      await expect(
        page.getByText(SEED_NAMES.hiddenSlot, { exact: true }),
      ).toHaveCount(0);
      await expect(page.getByRole("alertdialog")).toHaveCount(0);
      await expectNavDimmed(page);
    });

    // Mutation: pass `searchOpensGauge` as `true` (App.tsx): the gauge's panel
    // opens over the route being drawn when the flight lands.
    test("a route being drawn: a gauge result flies and opens no panel", async ({
      page,
    }) => {
      await withGauge(page);
      await openMap(page);
      await tools(page).click();
      await tray(page).getByRole("button", { name: "Draw a route" }).click();
      const draw = page
        .locator("aside")
        .getByRole("heading", { level: 2, name: "New route" });
      await expect(draw).toBeVisible();
      // The gauge is in the search once the file has arrived.
      await expect(async () => {
        await page.getByLabel("Search places and locations").fill("upper colo");
        await expect(
          page.getByRole("option", { name: GAUGE_OPTION }).first(),
        ).toBeVisible({ timeout: 1_500 });
      }).toPass({ timeout: 15_000 });
      await page.getByRole("option", { name: GAUGE_OPTION }).first().click();
      await page.waitForTimeout(2_500);
      await expect(draw).toBeVisible();
      await expect(
        page.getByRole("dialog", { name: "River gauge" }),
      ).toHaveCount(0);
    });

    // Mutation: put NavRail back inside the `.dimmed` wrapper, or drop the
    // `[inert]` opacity rule from NavRail.module.css: the bar is then either
    // under the map (opacity wrapper) or not dimmed at all.
    test("the Add a place pick dims the nav where it can be seen", async ({
      page,
    }) => {
      await openMap(page);
      await tools(page).click();
      await tray(page).getByRole("button", { name: "Add a place" }).click();
      await expect(
        page.getByText(/(Tap|Click) the map to select a location/),
      ).toBeVisible();
      await expectNavDimmed(page);
      await page.keyboard.press("Escape");
      await expect(nav(page)).not.toHaveAttribute("inert");
    });
  });
}

// Mutation: pass `searchOpensGauge` as `!planOnMap && !mapFlowActive` (App.tsx):
// with a plan on the map a gauge result only flies, though a press on its dot
// opens the panel there.
test("with a plan on the map, a gauge result still opens its panel", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await withGauge(page);
  await openMap(page);
  await page.getByRole("button", { name: /^Plans/ }).click();
  await page
    .getByRole("button", { name: SEED_NAMES.planWollangambe, exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Back to my map" }),
  ).toBeVisible({ timeout: 15_000 });
  await expect(async () => {
    await page.getByLabel("Search places and locations").fill("upper colo");
    await expect(
      page.getByRole("option", { name: GAUGE_OPTION }).first(),
    ).toBeVisible({ timeout: 1_500 });
  }).toPass({ timeout: 15_000 });
  await page.getByRole("option", { name: GAUGE_OPTION }).first().click();
  await expect(page.getByRole("dialog", { name: "River gauge" })).toBeVisible({
    timeout: 5_000,
  });
});

// Mutation: drop the `searchSelects` effect in Map.tsx that cancels a landing
// already under way: a place picked just before Draw is armed opens its pin
// sheet when the flight lands, over the route (a desk opens the page at once,
// so it has no flight to race).
test("phone: a place picked, then Draw armed before the flight lands, opens no page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openMap(page);
  await page
    .getByLabel("Search places and locations")
    .fill(SEED_NAMES.hiddenSlot);
  await expect(
    page
      .getByRole("option", { name: new RegExp(SEED_NAMES.hiddenSlot) })
      .first(),
  ).toBeVisible();
  await pickThenArmDraw(page, new RegExp(SEED_NAMES.hiddenSlot));
  const draw = page
    .locator("aside")
    .getByRole("heading", { level: 2, name: "New route" });
  await expect(draw).toBeVisible();
  await page.waitForTimeout(2_500);
  await expect(draw).toBeVisible();
  await expect(
    page.getByText(SEED_NAMES.hiddenSlot, { exact: true }),
  ).toHaveCount(0);
});

// Mutation: drop the `searchOpensGauge` effect in Map.tsx that cancels a landing
// already under way: a gauge picked just before Draw is armed opens its panel
// when the flight lands, over the route.
test("a gauge picked, then Draw armed before the flight lands: no panel opens", async ({
  page,
}) => {
  await withGauge(page);
  await openMap(page);
  await expect(async () => {
    await page.getByLabel("Search places and locations").fill("upper colo");
    await expect(
      page.getByRole("option", { name: GAUGE_OPTION }).first(),
    ).toBeVisible({ timeout: 1_500 });
  }).toPass({ timeout: 15_000 });
  await pickThenArmDraw(page, GAUGE_OPTION);
  const draw = page
    .locator("aside")
    .getByRole("heading", { level: 2, name: "New route" });
  await expect(draw).toBeVisible();
  await page.waitForTimeout(2_500);
  await expect(draw).toBeVisible();
  await expect(page.getByRole("dialog", { name: "River gauge" })).toHaveCount(
    0,
  );
});
