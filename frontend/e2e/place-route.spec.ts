import { test, expect, type Page } from "./__fixtures__/test";
import { SEED_NAMES } from "../../api/prisma/seedNames";

// A place's route is added from its own page, or from the same section in its
// edit dialog: from a way already in the account, or from a GPX/KML file. The seed
// gives alice a place with no way (Hidden Slot), a drawn route
// that is on no place (Du Faur Head approach) and imports and recordings that
// are on none. Each case puts the account back as it found it.

// Both cases use the one place, so they cannot overlap.
test.describe.configure({ mode: "serial" });
test.use({ viewport: { width: 1440, height: 900 } });

async function openHiddenSlot(page: Page) {
  await page.goto("/");
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
  await page.getByRole("button", { name: "Places", exact: true }).click();
  const aside = page.locator("aside");
  await aside
    .locator("[data-place-id]")
    .filter({ hasText: SEED_NAMES.hiddenSlot })
    .first()
    .click();
  await expect(aside.getByText("No routes yet.")).toBeVisible({
    timeout: 15_000,
  });
  return aside;
}

// Mutation: drop the owner-only "Add a way" button from the Routes section, or
// stop `updateRoute` writing the placeId.
test("an owner adds a route from a way already in the app", async ({
  page,
}) => {
  const aside = await openHiddenSlot(page);
  await aside.getByRole("button", { name: "Add a way" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a way" });
  await dialog
    .getByRole("button", { name: /^Choose a route you drew/ })
    .click();
  // A sub-view is the same dialog, retitled for the step.
  await page
    .getByRole("dialog", { name: "Choose a route you drew" })
    .getByRole("button", { name: new RegExp(`^${SEED_NAMES.duFaurApproach}`) })
    .click();

  try {
    await expect(page.getByText("Route added to this place.")).toBeVisible();
    await expect(aside.getByText(SEED_NAMES.duFaurApproach)).toBeVisible();
    await expect(
      aside.getByRole("button", { name: "Add a way" }),
    ).toBeVisible();
  } finally {
    // Put it back, even when an assertion failed: the cases share one place.
    const unlink = aside.getByRole("button", {
      name: "Unlink from this place",
    });
    if ((await unlink.count()) > 0) {
      await unlink.click();
      await expect(page.getByText("Route unlinked.")).toBeVisible();
    }
  }
});

// Mutation: give the edit dialog its own route uploader again, or drop the
// Routes section from it.
test("the edit dialog adds a route through the same dialog", async ({
  page,
}) => {
  const aside = await openHiddenSlot(page);
  await page.getByRole("button", { name: "Back to Places" }).click();
  await aside
    .locator("[data-place-id]")
    .filter({ hasText: SEED_NAMES.hiddenSlot })
    .getByRole("button", { name: /^Actions for / })
    .click();
  await page.getByRole("menuitem", { name: "Edit place" }).click();
  const edit = page.getByRole("dialog", { name: "Edit place" });
  await expect(edit.getByText("No routes yet.")).toBeVisible();
  await edit.getByRole("button", { name: "Add a way" }).click();
  await page
    .getByRole("dialog", { name: "Add a way" })
    .getByRole("button", { name: /^Choose a route you drew/ })
    .click();
  await page
    .getByRole("dialog", { name: "Choose a route you drew" })
    .getByRole("button", { name: new RegExp(`^${SEED_NAMES.duFaurApproach}`) })
    .click();

  try {
    await expect(page.getByText("Route added to this place.")).toBeVisible();
    await expect(edit.getByText(SEED_NAMES.duFaurApproach)).toBeVisible();
    // The page under the dialog shows it too, without a Save.
    await expect(aside.getByText(SEED_NAMES.duFaurApproach)).toBeVisible();
  } finally {
    const unlink = edit.getByRole("button", { name: "Unlink from this place" });
    if ((await unlink.count()) > 0) {
      await unlink.click();
      await expect(page.getByText("Route unlinked.")).toBeVisible();
    }
  }
});

// Mutation: send the picked file to the edit dialog's uploader only, or skip
// the extension check.
test("an owner adds a route from a GPX file", async ({ page }) => {
  const aside = await openHiddenSlot(page);
  await aside.getByRole("button", { name: "Add a way" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a way" });
  await dialog.locator('input[type="file"]').setInputFiles({
    name: "e2e-line.gpx",
    mimeType: "application/gpx+xml",
    buffer: Buffer.from(
      '<?xml version="1.0"?><gpx version="1.1" creator="e2e" xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg><trkpt lat="-33.60" lon="150.30"/><trkpt lat="-33.61" lon="150.31"/></trkseg></trk></gpx>',
    ),
  });

  try {
    await expect(page.getByText("Route added to this place.")).toBeVisible();
    await expect(aside.getByText("e2e-line", { exact: true })).toBeVisible();
  } finally {
    // Put it back, even when an assertion failed.
    const unlink = aside.getByRole("button", {
      name: "Unlink from this place",
    });
    if ((await unlink.count()) > 0) {
      await unlink.click();
      await expect(page.getByText("Route unlinked.")).toBeVisible();
    }
    // The route made from the file stays in Ways: delete it there.
    await page.getByRole("button", { name: "Ways", exact: true }).click();
    const row = aside.getByRole("button", { name: "Actions for e2e-line" });
    if ((await row.count()) > 0) {
      await row.click();
      await page.getByRole("menuitem", { name: "Delete" }).click();
      await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "Delete", exact: true })
        .click();
      await expect(row).toHaveCount(0);
    }
  }
});
