import { expect, test } from "./__fixtures__/test";

// A rail that swaps the form under it must not move when it does: the next
// chip would be somewhere else each time. Local only: it needs fake auth.
test.skip(
  !(process.env.E2E_BASE_URL ?? "http://localhost:5173").startsWith(
    "http://localhost",
  ),
  "needs the local fake-auth stack",
);

test.use({ viewport: { width: 1440, height: 900 } });

// Mutation: drop `margin-top` from `.large` in Dialog.module.css, and the
// dialog centres itself again.
test("Make a map's formats stay put", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  await page
    .getByRole("group", { name: "Tools" })
    .getByText("Make a map")
    .click();
  const dialog = page.locator("dialog[open]");
  const rail = dialog.getByRole("radiogroup", { name: "Format", exact: true });
  const chips = rail.getByRole("radio");
  await expect(chips).toHaveCount(4);
  const tops = new Set<number>();
  const heights = new Set<number>();
  for (const chip of await chips.all()) {
    await chip.click();
    await expect(chip).toHaveAttribute("aria-checked", "true");
    tops.add(Math.round((await rail.boundingBox())!.y));
    heights.add(Math.round((await dialog.boundingBox())!.height));
  }
  // The premise: the forms differ in height, or nothing could have moved.
  expect(heights.size).toBeGreaterThan(1);
  expect(tops.size).toBe(1);
});
