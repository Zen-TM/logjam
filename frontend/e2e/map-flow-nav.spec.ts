import { test, expect, type Page } from "@playwright/test";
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
