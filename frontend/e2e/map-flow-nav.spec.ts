import { test, expect, type Page } from "@playwright/test";
import { expectNavDimmed } from "./__fixtures__/navDimmed";

// While a map flow runs (a route being drawn, a pick, a frame, a box) the page
// nav is dimmed and does nothing, as Logjam GPS's tab bar does while editing:
// one rule, `mapFlowActive` in App.tsx, for every flow and both nav forms.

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

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("drawing a filter area dims the nav where it can be seen", async ({
    page,
  }) => {
    await openMap(page);
    await nav(page).getByRole("button", { name: "Places" }).click();
    const places = page.getByRole("complementary", { name: "Places" });
    await places
      .getByRole("button", { name: /Sort and filter|Filter/ })
      .first()
      .click();
    await places
      .getByRole("region", { name: "Sort and filter" })
      .getByRole("button", { name: "Draw on map" })
      .click();
    await expectNavDimmed(page);
  });
});
