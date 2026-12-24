import { expect, test, type Locator, type Page } from "@playwright/test";

// A rail that swaps the panel under it must not move when it does: the next
// chip would be somewhere else each time. Local only: it needs fake auth.
test.skip(
  !(process.env.E2E_BASE_URL ?? "http://localhost:5173").startsWith(
    "http://localhost",
  ),
  "needs the local fake-auth stack",
);

test.use({ viewport: { width: 1440, height: 900 } });

/** Presses every chip; the rail's top and the panel's height after each. */
async function walk(panel: Locator, rail: Locator) {
  const chips = rail.getByRole("radio");
  await expect(chips).toHaveCount(4);
  const tops: number[] = [];
  const heights: number[] = [];
  for (const chip of await chips.all()) {
    await chip.click();
    await expect(chip).toHaveAttribute("aria-checked", "true");
    tops.push(Math.round((await rail.boundingBox())!.y));
    heights.push(Math.round((await panel.boundingBox())!.height));
  }
  // The premise: the tabs differ in height, or nothing could have moved.
  expect(new Set(heights).size).toBeGreaterThan(1);
  return new Set(tops);
}

async function openApp(page: Page) {
  await page.goto("/");
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
}

// Mutation: drop `margin-top` from `.large` in Dialog.module.css, and the
// dialog centres itself again.
test("Make a map's formats stay put", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  await page
    .getByRole("group", { name: "Tools" })
    .getByText("Make a map")
    .click();
  const dialog = page.locator("dialog[open]");
  const rail = dialog.getByRole("radiogroup", { name: "Format", exact: true });
  expect((await walk(dialog, rail)).size).toBe(1);
});

// Mutation: open the Layers popover with `placement="top-end"`, and it grows
// from its bottom edge.
test("the Layers tabs stay put", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "Layers", exact: true }).click();
  const popover = page.getByRole("dialog", { name: "Map layers" });
  const rail = popover.getByRole("radiogroup", { name: "Layers view" });
  expect((await walk(popover, rail)).size).toBe(1);
});
