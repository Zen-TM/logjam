import { test, expect, type Page } from "./__fixtures__/test";

// Reload, closing the tab and Back off the site lose a form's typing, so while
// one holds work the browser asks first (`useLeaveGuard`, the same signal as
// the form's discard confirm). A clean form leaves without a question.
// Mutation (the dialogs): drop the `useLeaveGuard(discard !== null)` line from
// Dialog.tsx.

test.use({ viewport: { width: 1440, height: 900 } });

async function openAddPlace(page: Page) {
  await page.goto("/");
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
  await page.getByRole("button", { name: "Places", exact: true }).click();
  await page.getByRole("button", { name: /^Add/ }).first().click();
  await page.getByRole("menuitem", { name: "Add a place" }).click();
  const form = page.getByRole("dialog", { name: "Add a place" });
  await expect(form).toBeVisible();
  return form;
}

/** Reloads and says whether the browser raised its leave prompt. */
async function reloadAsks(page: Page) {
  let asked = false;
  page.on("dialog", (dialog) => {
    if (dialog.type() === "beforeunload") asked = true;
    void dialog.accept();
  });
  await page.reload();
  return asked;
}

test("reloading a typed form asks first", async ({ page }) => {
  const form = await openAddPlace(page);
  await form.getByLabel(/^Name/).first().fill("Unsaved name");
  expect(await reloadAsks(page)).toBe(true);
});

test("reloading with a clean form does not ask", async ({ page }) => {
  const form = await openAddPlace(page);
  await form.getByLabel(/^Name/).first().click();
  expect(await reloadAsks(page)).toBe(false);
});

test("the question stops once the form is discarded", async ({ page }) => {
  const form = await openAddPlace(page);
  await form.getByLabel(/^Name/).first().fill("Unsaved name");
  await form.getByRole("button", { name: "Cancel" }).click();
  await page
    .getByRole("alertdialog", { name: "Discard this place?" })
    .getByRole("button", { name: "Discard" })
    .click();
  await expect(form).toBeHidden();
  expect(await reloadAsks(page)).toBe(false);
});

async function openTool(page: Page, tool: string) {
  await page.goto("/");
  const canvas = page.locator("canvas.maplibregl-canvas");
  await expect(canvas).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: "Zoom in" })).toBeEnabled();
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  await page
    .getByRole("group", { name: "Tools" })
    .getByRole("button", { name: tool })
    .click();
  return canvas;
}

// Mutation: delete the `useLeaveGuard(draftChanged && drawingRoute)` line from
// App.tsx.
test("reloading with a route being drawn asks first", async ({ page }) => {
  const canvas = await openTool(page, "Draw a route");
  await expect(
    page.locator("aside").getByRole("heading", { level: 2, name: "New route" }),
  ).toBeVisible();
  await canvas.click({ position: { x: 600, y: 300 } });
  expect(await reloadAsks(page)).toBe(true);
});

// Mutation: drop `&& drawingRoute` from that line: Measure borrows the draft's
// points and a throwaway measurement would ask.
test("reloading after a measurement does not ask", async ({ page }) => {
  const canvas = await openTool(page, "Measure distance");
  await expect(
    page
      .locator("aside")
      .getByRole("heading", { level: 2, name: "Measure distance" }),
  ).toBeVisible();
  await canvas.click({ position: { x: 600, y: 300 } });
  await canvas.click({ position: { x: 700, y: 350 } });
  expect(await reloadAsks(page)).toBe(false);
});
