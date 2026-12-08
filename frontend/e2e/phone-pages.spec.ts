import { test, expect, type Page } from "@playwright/test";

// A map flow on a phone hides the open page and brings it back: the page stays
// mounted, so what the user had open in it (a filter sheet, a form's page) is
// there when the flow ends.

test.use({ viewport: { width: 390, height: 844 } });

async function openPlaces(page: Page) {
  await page.goto("/");
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByRole("button", { name: "Zoom in" })).toBeEnabled();
  await page.getByRole("button", { name: "Places", exact: true }).click();
  const places = page.getByRole("complementary", { name: "Places" });
  await expect(places.locator("[data-place-id]").first()).toBeVisible({
    timeout: 15_000,
  });
  return places;
}

// Mutation: put `setActivePanel(null)` back in `startFilterAreaSelection` for a
// phone: Cancel then lands on the map, with Places and its filter sheet gone.
test("drawing a filter area hides Places, and Cancel brings it back with its filter sheet open", async ({
  page,
}) => {
  const places = await openPlaces(page);
  await places
    .getByRole("button", { name: /Sort and filter|Filter/ })
    .first()
    .click();
  const sheet = places.getByRole("region", { name: "Sort and filter" });
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: "Draw on map" }).click();

  // The page is out of sight and out of reach, but still in the document.
  await expect(places).toBeHidden();
  await expect(page.locator("#panel")).toHaveAttribute("inert", "");
  // The map is live: nothing inert, and Cancel sits above the tab bar.
  await expect(page.locator("#main-content")).not.toHaveAttribute("inert");
  const cancel = page.getByRole("button", { name: "Cancel", exact: true });
  const tabs = (await page
    .getByRole("navigation", { name: "Pages" })
    .boundingBox())!;
  expect(
    (await cancel.boundingBox())!.y + (await cancel.boundingBox())!.height,
  ).toBeLessThanOrEqual(tabs.y);

  await cancel.click();
  await expect(places).toBeVisible();
  await expect(page.locator("#panel")).not.toHaveAttribute("inert");
  await expect(sheet).toBeVisible();
  await expect(page.locator("#main-content")).toHaveAttribute("inert", "");
});

// Mutation: drop `data-hidden-for-map` or `inert` from SidebarPanel's page: it
// then covers the pick.
test("a form's Select on map hides the page, and the form returns over it", async ({
  page,
}) => {
  const places = await openPlaces(page);
  await places.getByRole("button", { name: /^Add/ }).first().click();
  await page.getByRole("menuitem", { name: "Add a place" }).click();
  const form = page.getByRole("dialog", { name: "Add a place" });
  await form.getByRole("button", { name: "Select on map" }).click();
  await expect(places).toBeHidden();

  const canvas = (await page
    .locator("canvas.maplibregl-canvas")
    .boundingBox())!;
  await page.mouse.click(
    canvas.x + canvas.width * 0.5,
    canvas.y + canvas.height * 0.3,
  );
  await expect(form).toBeVisible();
  await expect(form.getByLabel(/^Latitude/)).not.toHaveValue("");
  // Closed unsaved (a spot is a change, so it asks), the page is under it as
  // it was.
  await page.keyboard.press("Escape");
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Discard" })
    .click();
  await expect(form).toHaveCount(0);
  await expect(places).toBeVisible();
});

// The map's docked panels are top-layer popovers: a tab pressed by key is no
// outside press, so they would stay over the page, inert, with no way to
// dismiss them. Mutation: drop `pageCoversMap` from Map's `asked` reset.
test("a map point panel left open closes when a tab opens a page", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Zoom in" })).toBeEnabled({
    timeout: 15_000,
  });
  await page.locator("canvas.maplibregl-canvas").focus();
  await page.keyboard.press("Enter");
  const panel = page.getByRole("dialog", { name: "This point" });
  await expect(panel).toBeVisible();
  const trips = page
    .getByRole("navigation", { name: "Pages" })
    .getByRole("button", { name: "Trips" });
  await trips.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { level: 2, name: "Trips", exact: true }),
  ).toBeVisible();
  await expect(panel).toHaveCount(0);
});
