import { test, expect, type Page } from "@playwright/test";
import { SEED_NAMES } from "../../api/prisma/seedNames";

// A place offers the same verbs from its row as from its page
// (`PLACE_VERBS` in `@logjam/shared`). The row runs what it can; a verb that
// needs a form or a confirm opens the place's page and runs there. Red when
// the row's menu withholds a verb, or the hand-off stops arriving.

async function openPlaces(page: Page) {
  await page.goto("/");
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
  await page.getByRole("button", { name: "Places", exact: true }).click();
  const aside = page.locator("aside");
  await expect(aside.locator("[data-place-id]").first()).toBeVisible({
    timeout: 15_000,
  });
  return aside;
}

test.use({ viewport: { width: 1440, height: 900 } });

// Mutation: point the chip back at `setActivePanel("settings")`.
test("New type opens the form over Places, not the Settings page", async ({
  page,
}) => {
  const aside = await openPlaces(page);
  await aside.getByRole("button", { name: "New type" }).click();
  await expect(
    page.getByRole("dialog", { name: "New place type" }),
  ).toBeVisible();
  await expect(aside.getByRole("heading", { name: "Places" })).toBeVisible();
});

test("an owned place's row has every verb, and Edit opens the form on its page", async ({
  page,
}) => {
  const aside = await openPlaces(page);
  await aside.getByRole("button", { name: /^Sort and filter/ }).click();
  await aside.getByRole("button", { name: /^Visited/ }).click();
  await aside.getByRole("button", { name: "Done" }).click();
  await aside
    .getByRole("button", { name: /^Actions for / })
    .first()
    .click();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem")).toHaveText([
    "Open place",
    "Log a trip here",
    "Edit place",
    "Sharpen an area here",
    "Make a map here",
    "Export…",
    "Share…",
    "Delete place",
  ]);

  await menu.getByRole("menuitem", { name: "Edit place" }).click();
  await expect(page.getByRole("dialog", { name: "Edit place" })).toBeVisible();
  // The page it was handed to is underneath, not the list.
  await expect(
    aside.getByRole("button", { name: "Back to Places" }),
  ).toHaveCount(1);
});

test("a shared place's row offers to keep and to let go, never to edit or delete", async ({
  page,
}) => {
  const aside = await openPlaces(page);
  await aside.getByRole("button", { name: /^Sort and filter/ }).click();
  await aside.getByRole("button", { name: /^Shared/ }).click();
  await aside.getByRole("button", { name: "Done" }).click();
  await aside
    .getByRole("button", { name: /^Actions for / })
    .first()
    .click();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem")).toHaveText([
    "Open place",
    "Sharpen an area here",
    "Make a map here",
    "Export…",
    "Save a copy",
    "Save a copy and remove",
    "Remove from my account",
    "Report this place",
    "Block the owner",
  ]);

  // The confirm lives on the place's page; the row hands the verb over.
  await menu.getByRole("menuitem", { name: "Remove from my account" }).click();
  await expect(
    page.getByRole("heading", { name: "Remove shared place?" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
});

// Mutation: drop the owner-only PlacePicker or the Unlink menu entry from the
// "linkedPlaces" section, or the MediaUpload from "photos", in PlaceDetailPanel.
// The link is taken back in a `finally`, so a red run leaves nothing behind.
test("an owner links and unlinks places, and adds photos, on the place's page", async ({
  page,
}) => {
  const aside = await openPlaces(page);
  const other = (
    (await aside.locator("[data-place-id] >> nth=1").innerText()) || ""
  ).split("\n")[0];
  await aside.locator("[data-place-id]").first().click();

  await expect(aside.getByText("Drop files or click to upload")).toBeVisible();

  const options = aside.getByRole("button", { name: `Options for ${other}` });
  const unlink = async () => {
    await options.click();
    await page
      .getByRole("menuitem", { name: "Unlink from this place" })
      .click();
    // The toast comes before the refetch: the link is gone from the account
    // only once the row leaves the list.
    await expect(options).toBeHidden();
  };
  await aside.getByRole("combobox", { name: "Link a place" }).fill(other);
  await page.getByRole("option", { name: other, exact: true }).first().click();
  try {
    await expect(page.getByText(`Linked to ${other}.`)).toBeVisible();
    await unlink();
    await expect(page.getByText("Unlinked.")).toBeVisible();
  } finally {
    // The link is on the account the moment it is made: take it back whatever
    // failed above, or the next run starts with it (and the menu lists differ).
    if (await page.getByRole("menu").count())
      await page.keyboard.press("Escape");
    if (await options.count()) await unlink();
  }
});

// At phone width a page covers the map, so a place, a way and a plan each get
// Show on map: it closes the page to the Map, fitted to the thing, and Back
// returns to the page (`coversMap` in `@logjam/shared`).
test.describe("Show on map at phone width", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  const tabs = (page: Page) => page.getByRole("navigation", { name: "Pages" });
  const aside = (page: Page, name: string) =>
    page.getByRole("complementary", { name, exact: true });
  const lit = (page: Page) =>
    tabs(page).locator('button[data-active="true"]').first();

  async function start(page: Page) {
    await page.goto("/");
    await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByRole("button", { name: "Zoom in" })).toBeEnabled();
  }

  // Mutation: drop `coversMap` from the page's verbs (`showOnMap != null`), or
  // push nothing in `showOnMap` (App.tsx): there is then no button, or Back
  // leaves the Map for the list.
  test("a place's page closes to the Map, and Back returns to the page", async ({
    page,
  }) => {
    await start(page);
    await tabs(page).getByRole("button", { name: "Places" }).click();
    await aside(page, "Places")
      .getByRole("button", { name: SEED_NAMES.claustral, exact: true })
      .click();
    const placePage = aside(page, SEED_NAMES.claustral);
    await placePage.getByRole("button", { name: "Show on map" }).click();
    await expect(page.locator("#panel")).toHaveCount(0);
    await expect(lit(page)).toHaveAccessibleName("Map");
    await expect(page.getByRole("button", { name: "Zoom in" })).toBeEnabled();

    await page.goBack();
    await expect(placePage).toBeVisible();
    await expect(lit(page)).toHaveAccessibleName("Places");
  });

  // Presses a place's route file with its download held back, so the user can
  // act before it lands. `land` lets it through and waits for the line.
  async function pressRouteFile(page: Page) {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let asked = 0;
    await page.route(/\.gpx(\?|$)/, async (route) => {
      asked++;
      await held;
      await route.continue();
    });
    await start(page);
    await tabs(page).getByRole("button", { name: "Places" }).click();
    await aside(page, "Places")
      .getByRole("button", { name: "Empress Falls", exact: true })
      .click();
    const placePage = aside(page, "Empress Falls");
    await placePage.getByRole("button", { name: /^Empress Falls abs/ }).click();
    const waiting = page.getByText("Opening the route…");
    await expect(waiting).toBeVisible();
    const land = async () => {
      expect(asked).toBeGreaterThan(0);
      release();
      await expect(waiting).toHaveCount(0);
    };
    return { placePage, land };
  }

  // Mutation: have `fit` (App.tsx) call `showOnMap` whatever is up: the Map is
  // then pushed over itself, the line goes, and the first Back does nothing.
  test("a route file that lands on the Map keeps the page one Back away", async ({
    page,
  }) => {
    const { placePage, land } = await pressRouteFile(page);
    await placePage.getByRole("button", { name: "Show on map" }).click();
    await expect(page.locator("#panel")).toHaveCount(0);
    await land();
    await page.goBack();
    await expect(placePage).toBeVisible();
  });

  // Mutation: drop the open-dialog test from `fit`: the page leaves for the
  // Map and takes the form, and what was typed in it, along.
  test("a route file that lands under an open form leaves the form up", async ({
    page,
  }) => {
    const { placePage, land } = await pressRouteFile(page);
    await placePage.getByRole("button", { name: /^Actions for / }).click();
    await page.getByRole("menuitem", { name: "Edit place" }).click();
    const form = page.getByRole("dialog", { name: "Edit place" });
    const name = form.getByLabel("Name", { exact: true });
    await name.fill("Half typed");
    await land();
    await expect(name).toHaveValue("Half typed");
  });

  // Mutation: drop `[data-hidden-for-map]` from `fit`: a form that is away
  // picking its point on the map is no open dialog, and goes with its page.
  test("a route file that lands while a form picks on the map leaves the form", async ({
    page,
  }) => {
    const { placePage, land } = await pressRouteFile(page);
    await placePage.getByRole("button", { name: /^Actions for / }).click();
    await page.getByRole("menuitem", { name: "Edit place" }).click();
    const form = page.getByRole("dialog", { name: "Edit place" });
    const name = form.getByLabel("Name", { exact: true });
    await name.fill("Half typed");
    await form.getByRole("button", { name: "Select on map" }).click();
    await expect(form).toHaveCount(0);
    await land();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(name).toHaveValue("Half typed");
  });

  test("a place's row offers Show on map after Open place", async ({
    page,
  }) => {
    await start(page);
    await tabs(page).getByRole("button", { name: "Places" }).click();
    await aside(page, "Places")
      .getByRole("button", { name: /^Actions for / })
      .first()
      .click();
    const items = page.getByRole("menu").getByRole("menuitem");
    await expect(items.nth(0)).toHaveText("Open place");
    await expect(items.nth(1)).toHaveText("Show on map");
    await items.nth(1).click();
    await expect(page.locator("#panel")).toHaveCount(0);
    await page.goBack();
    await expect(aside(page, "Places")).toBeVisible();
  });

  // Mutation: drop `way.bounds` from `wayVerbs`' test, or the "show" case from
  // `WayDetailPanel`'s `runVerb`.
  test("a way's page closes to the Map, and Back returns to the page", async ({
    page,
  }) => {
    await start(page);
    await tabs(page).getByRole("button", { name: "Ways" }).click();
    await aside(page, "Ways")
      .getByRole("button", { name: SEED_NAMES.duFaurApproach })
      .first()
      .click();
    const wayPage = page.locator("#panel");
    await wayPage.getByRole("button", { name: /^Actions for / }).click();
    await page.getByRole("menuitem", { name: "Show on map" }).click();
    await expect(page.locator("#panel")).toHaveCount(0);
    await expect(lit(page)).toHaveAccessibleName("Map");

    await page.goBack();
    await expect(wayPage).toBeVisible();
    await expect(lit(page)).toHaveAccessibleName("Ways");
  });

  // Mutation: stop fetching the plan while `planShownOnMap` (App.tsx's
  // `usePlan`): the page closes but the plan's notice never shows.
  test("a plan's page shows it on the map with its notice, and Back returns to the page", async ({
    page,
  }) => {
    await start(page);
    await tabs(page).getByRole("button", { name: /^More/ }).click();
    await aside(page, "More")
      .getByRole("button", { name: /^Plans/ })
      .click();
    await aside(page, "Plans")
      .getByRole("button", { name: SEED_NAMES.planWollangambe, exact: true })
      .click();
    const planPage = page.locator("#panel");
    await planPage.getByRole("radio", { name: /^Map/ }).click();
    await planPage.getByRole("button", { name: "Show on map" }).click();
    await expect(page.locator("#panel")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Back to my map" }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(lit(page)).toHaveAccessibleName("Map");

    await page.goBack();
    await expect(planPage).toBeVisible();
    // On the view it left, not the write-up.
    await expect(planPage.getByRole("radio", { name: /^Map/ })).toBeChecked();
  });

  // Mutation: drop the restore from the `!isNarrow && shownOnMap` branch
  // (App.tsx): widening lands on an empty map, the plan no longer drawn.
  test("widening past a phone while a plan is shown opens its page beside the map", async ({
    page,
  }) => {
    await start(page);
    await tabs(page).getByRole("button", { name: /^More/ }).click();
    await aside(page, "More")
      .getByRole("button", { name: /^Plans/ })
      .click();
    await aside(page, "Plans")
      .getByRole("button", { name: SEED_NAMES.planWollangambe, exact: true })
      .click();
    await page.locator("#panel").getByRole("radio", { name: /^Map/ }).click();
    await page
      .locator("#panel")
      .getByRole("button", { name: "Show on map" })
      .click();
    await expect(page.locator("#panel")).toHaveCount(0);

    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(
      page.locator("#panel").getByRole("heading", {
        level: 2,
        name: SEED_NAMES.planWollangambe,
      }),
    ).toBeVisible();
  });
});

// Beside the map, opening a place already shows it there.
test("a desk's place page has no Show on map", async ({ page }) => {
  const aside = await openPlaces(page);
  await aside
    .getByRole("button", { name: SEED_NAMES.claustral, exact: true })
    .click();
  await expect(
    aside.getByRole("heading", { name: SEED_NAMES.claustral }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Show on map" })).toHaveCount(
    0,
  );
});
