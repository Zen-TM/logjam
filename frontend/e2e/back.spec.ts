import { test, expect, type Page } from "./__fixtures__/test";
import { SEED_NAMES } from "../../api/prisma/seedNames";
import { bring, loadedMap, whereIs } from "./__fixtures__/mapPress";
import { expectNavDimmed } from "./__fixtures__/navDimmed";

// A phone's Back (the gesture, the browser's button) undoes one layer, the one
// Escape and × undo; no URL changes (`ui/backLayers.ts`). `page.goBack()` is the
// browser's Back. At desk width nothing is mirrored in history.

const tabs = (page: Page) => page.getByRole("navigation", { name: "Pages" });
const lit = (page: Page) =>
  tabs(page).locator('button[data-active="true"]').first();
// A page is the `aside` landmark, named for what it shows.
const aside = (page: Page, name: string) =>
  page.getByRole("complementary", { name, exact: true });

async function start(page: Page) {
  await page.goto("/");
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByRole("button", { name: "Zoom in" })).toBeEnabled();
}

const back = async (page: Page) => {
  await page.goBack();
};

test.describe("at phone width", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  // Mutation: drop the page stack's `popPage` from a detail page's `onBack`:
  // Back then lands on Places for the trip's place too (the next test).
  test("a place opened from Places goes back to Places, then to the Map", async ({
    page,
  }) => {
    await start(page);
    const urlBefore = page.url();
    const length = await page.evaluate(() => history.length);

    await tabs(page).getByRole("button", { name: "Places" }).click();
    await aside(page, "Places")
      .getByRole("button", { name: SEED_NAMES.claustral, exact: true })
      .click();
    await expect(aside(page, SEED_NAMES.claustral)).toBeVisible();
    await expect(lit(page)).toHaveAccessibleName("Places");
    // One entry for the page, one for the arrow inside it.
    expect(await page.evaluate(() => history.length)).toBe(length + 2);

    await back(page);
    await expect(aside(page, "Places")).toBeVisible();
    await expect(aside(page, SEED_NAMES.claustral)).toHaveCount(0);

    await back(page);
    await expect(page.locator("#panel")).toHaveCount(0);
    await expect(lit(page)).toHaveAccessibleName("Map");
    expect(page.url()).toBe(urlBefore);
    await expect
      .poll(() => page.evaluate(() => history.state?.logjamDepth ?? 0))
      .toBe(0);
  });

  test("a place opened from a trip goes back to the trip, and Trips stays lit", async ({
    page,
  }) => {
    await start(page);
    await tabs(page).getByRole("button", { name: "Trips" }).click();
    await aside(page, "Trips")
      .getByRole("button", { name: /^Actions for / })
      .first()
      .click();
    await page.getByRole("menuitem", { name: "Open trip" }).click();
    await expect(aside(page, "Trip")).toBeVisible();
    await aside(page, "Trip")
      .getByRole("button", { name: SEED_NAMES.claustral, exact: true })
      .click();
    await expect(aside(page, SEED_NAMES.claustral)).toBeVisible();
    await expect(lit(page)).toHaveAccessibleName("Trips");
    await expect(
      page.getByRole("button", { name: /^Back to Trip$/ }),
    ).toBeVisible();

    await back(page);
    await expect(aside(page, "Trip")).toBeVisible();
    await back(page);
    await expect(aside(page, "Trips")).toBeVisible();
    await back(page);
    await expect(page.locator("#panel")).toHaveCount(0);
  });

  // Mutation: drop the `litTab` NavRail is given (Places is then lit), or the
  // Map's entry from `stackAfterOpen` (Back then goes to the list).
  test("a place opened from a search hit keeps Map lit and goes back to the Map", async ({
    page,
  }) => {
    await start(page);
    const search = page.getByRole("combobox", {
      name: "Search places and locations",
    });
    await search.fill("Claustral");
    await page
      .getByRole("option", { name: new RegExp(SEED_NAMES.claustral) })
      .first()
      .click();
    // A hit on a phone opens the pin's verbs; Open place is the page.
    await page
      .getByRole("dialog", { name: SEED_NAMES.claustral })
      .getByRole("button", { name: "Open place" })
      .click();
    await expect(aside(page, SEED_NAMES.claustral)).toBeVisible();
    await expect(lit(page)).toHaveAccessibleName("Map");
    await expect(
      page.getByRole("button", { name: "Back to Map" }),
    ).toBeVisible();

    await back(page);
    await expect(page.locator("#panel")).toHaveCount(0);
    await expect(lit(page)).toHaveAccessibleName("Map");
  });

  // The pin's verbs are a docked panel (`PinSheet`, a `Popover docked`): Back
  // closes it, and the page its Open verb opens goes back to the Map. Mutation:
  // drop `useBackLayer` from `Popover`.
  test("Back closes a pin's verbs, and a place opened from them goes back to the Map", async ({
    page,
  }) => {
    await loadedMap(page);
    const pin = await bring(page, ["place-hit"], SEED_NAMES.claustral, 500);
    await page.mouse.click(pin.x, pin.y);
    const sheet = page.getByRole("dialog", { name: SEED_NAMES.claustral });
    await expect(sheet).toBeVisible();

    await back(page);
    await expect(sheet).toHaveCount(0);
    await expect(page.locator("#panel")).toHaveCount(0);

    // The sheet eased the map up for the pin; where it is now.
    const again = await bring(page, ["place-hit"], SEED_NAMES.claustral, 500);
    await page.mouse.click(again.x, again.y);
    await sheet.getByRole("button", { name: "Open place" }).click();
    await expect(aside(page, SEED_NAMES.claustral)).toBeVisible();
    await expect(lit(page)).toHaveAccessibleName("Map");
    await back(page);
    await expect(page.locator("#panel")).toHaveCount(0);
  });

  // Only a press on the map that closed the sheet is kept from opening it
  // again; one after Back is a new press. Mutation: drop `isDismissingPress()`
  // from `closePressed` in App.tsx, so Back arms the re-press guard.
  test("a pin pressed at once after Back opens its verbs again", async ({
    page,
  }) => {
    await loadedMap(page);
    const pin = await bring(page, ["place-hit"], SEED_NAMES.claustral, 500);
    await page.mouse.click(pin.x, pin.y);
    const sheet = page.getByRole("dialog", { name: SEED_NAMES.claustral });
    await expect(sheet).toBeVisible();
    const at = await whereIs(page, pin.lng, pin.lat);

    await back(page);
    await expect(sheet).toHaveCount(0);
    await page.mouse.click(at.x, at.y);
    await expect(sheet).toBeVisible();
  });

  // A drawing tool started from a pushed page keeps the page's stack, and so
  // does Measure armed over it. A map flow started from the Tools tray then
  // drops the tool, and the stack with it. Mutation: drop `|| activePanel ===
  // null` from App's stack clear: Places is then lit on the Map.
  test("a map flow started over a drawing tool leaves no stale stack", async ({
    page,
  }) => {
    await start(page);
    await tabs(page).getByRole("button", { name: "Places" }).click();
    await aside(page, "Places")
      .getByRole("button", { name: SEED_NAMES.hiddenSlot, exact: true })
      .click();
    await aside(page, SEED_NAMES.hiddenSlot)
      .getByRole("button", { name: "Add a way" })
      .click();
    await page
      .getByRole("dialog", { name: "Add a way" })
      .getByRole("button", { name: /Draw/ })
      .click();
    await expect(aside(page, "Draw a route")).toBeVisible();

    // By key: the sheet's grab bar sits over the bottom of the tray at its peek.
    const tool = async (name: string) => {
      await page.getByRole("button", { name: "Tools", exact: true }).click();
      await page
        .getByRole("group", { name: "Tools" })
        .getByRole("button", { name })
        .focus();
      await page.keyboard.press("Enter");
    };
    await tool("Measure distance");
    await expect(aside(page, "Measure distance")).toBeVisible();
    await tool("Add a place");
    await expect(
      page.getByText(/(Tap|Click) the map to select a location/),
    ).toBeVisible();
    // The tab bar is inert during the flow, so by text rather than by role.
    await expect(lit(page)).toContainText("Map");
    await back(page);
    await expect(page.locator("#panel")).toHaveCount(0);
    await expect(lit(page)).toContainText("Map");
  });

  // More is a page and its destinations have a back arrow to it, drawn by the
  // panel (`PanelBackContext`), not by the page. Mutation: register the Hero's
  // layer for its own `onBack` only (`!!onBack`): Back from Settings then goes
  // to the Map and skips More.
  test("Back walks More, Settings and a sub-page one layer at a time", async ({
    page,
  }) => {
    await start(page);
    await tabs(page).getByRole("button", { name: /^More/ }).click();
    await expect(aside(page, "More")).toBeVisible();
    await aside(page, "More")
      .getByRole("button", { name: "Settings", exact: true })
      .click();
    await expect(aside(page, "Settings")).toBeVisible();
    await aside(page, "Settings").locator("[data-row-open]").first().click();
    await expect(
      aside(page, "Settings").getByRole("button", {
        name: "Back to Settings",
      }),
    ).toBeVisible();

    await back(page);
    await expect(
      aside(page, "Settings").getByRole("button", { name: "Back to More" }),
    ).toBeVisible();
    await back(page);
    await expect(aside(page, "More")).toBeVisible();
    await expect(lit(page)).toHaveAccessibleName(/^More/);
    await back(page);
    await expect(page.locator("#panel")).toHaveCount(0);
  });

  // Mutation: stop `stackAfterOpen` clearing the stack for a root.
  test("a tab press forgets the stack: Back from its root is the Map", async ({
    page,
  }) => {
    await start(page);
    await tabs(page).getByRole("button", { name: "Trips" }).click();
    await aside(page, "Trips")
      .getByRole("button", { name: /^Actions for / })
      .first()
      .click();
    await page.getByRole("menuitem", { name: "Open trip" }).click();
    await aside(page, "Trip")
      .getByRole("button", { name: SEED_NAMES.claustral, exact: true })
      .click();
    await expect(aside(page, SEED_NAMES.claustral)).toBeVisible();

    await tabs(page).getByRole("button", { name: "Places" }).click();
    await expect(aside(page, "Places")).toBeVisible();
    await expect(lit(page)).toHaveAccessibleName("Places");
    await back(page);
    await expect(page.locator("#panel")).toHaveCount(0);
  });

  // Mutation: drop `useBackLayer` from `Dialog`: Back then leaves the Map
  // behind the form, or closes the page under it.
  test("Back closes a form, and asks first when it holds typing", async ({
    page,
  }) => {
    await start(page);
    await tabs(page).getByRole("button", { name: "Places" }).click();
    const open = async () => {
      await aside(page, "Places")
        .getByRole("button", { name: /^Add/ })
        .first()
        .click();
      await page.getByRole("menuitem", { name: "Add a place" }).click();
      const form = page.getByRole("dialog", { name: "Add a place" });
      await expect(form).toBeVisible();
      return form;
    };

    let form = await open();
    await back(page);
    await expect(form).toBeHidden();
    await expect(aside(page, "Places")).toBeVisible();

    form = await open();
    await form.getByLabel(/^Name/).first().fill("Unsaved name");
    await back(page);
    const confirm = page.getByRole("alertdialog", {
      name: "Discard this place?",
    });
    await expect(confirm).toBeVisible();
    await expect(form).toBeVisible();

    // Back on the confirm is Keep.
    await back(page);
    await expect(confirm).toBeHidden();
    await expect(form.getByLabel(/^Name/).first()).toHaveValue("Unsaved name");

    // The form still has its own entry: Back asks again.
    await back(page);
    await expect(confirm).toBeVisible();
    await confirm.getByRole("button", { name: "Discard" }).click();
    await expect(form).toBeHidden();
    await expect(aside(page, "Places")).toBeVisible();

    // No entry is left over: one Back is the Map.
    await back(page);
    await expect(page.locator("#panel")).toHaveCount(0);
  });

  // Mutation: drop the `mapMode` `useBackLayer` from App: Back then closes
  // Places under the pick.
  test("Back from a point pick cancels it and the form returns as it was", async ({
    page,
  }) => {
    await start(page);
    await tabs(page).getByRole("button", { name: "Places" }).click();
    await aside(page, "Places")
      .getByRole("button", { name: /^Add/ })
      .first()
      .click();
    await page.getByRole("menuitem", { name: "Add a place" }).click();
    const form = page.getByRole("dialog", { name: "Add a place" });
    await form.getByLabel(/^Name/).first().fill("Typed before the pick");
    await form.getByRole("button", { name: "Select on map" }).click();
    await expect(form).toBeHidden();
    await expect(
      page.getByText(/(Tap|Click) the map to select a location/),
    ).toBeVisible();

    await back(page);
    await expect(
      page.getByText(/(Tap|Click) the map to select a location/),
    ).toBeHidden();
    await expect(form).toBeVisible();
    await expect(form.getByLabel(/^Name/).first()).toHaveValue(
      "Typed before the pick",
    );
    await expect(aside(page, "Places")).toHaveCount(1);
  });

  test("Back closes the filter sheet, then Places leaves for the Map", async ({
    page,
  }) => {
    await start(page);
    await tabs(page).getByRole("button", { name: "Places" }).click();
    const places = aside(page, "Places");
    await places
      .getByRole("button", { name: /Sort and filter|Filter/ })
      .first()
      .click();
    const sheet = places.getByRole("region", { name: "Sort and filter" });
    await expect(sheet).toBeVisible();

    await back(page);
    await expect(sheet).toBeHidden();
    await expect(places).toBeVisible();
    await back(page);
    await expect(page.locator("#panel")).toHaveCount(0);
  });

  // Mutation: stop `mapInteractionActive` counting `selectingFilterArea`: Back
  // then closes the page under the pick.
  test("Back from drawing a filter area returns to Places with its filter sheet", async ({
    page,
  }) => {
    await start(page);
    await tabs(page).getByRole("button", { name: "Places" }).click();
    const places = aside(page, "Places");
    await places
      .getByRole("button", { name: /Sort and filter|Filter/ })
      .first()
      .click();
    const sheet = places.getByRole("region", { name: "Sort and filter" });
    await sheet.getByRole("button", { name: "Draw on map" }).click();
    await expect(places).toBeHidden();

    await back(page);
    await expect(places).toBeVisible();
    await expect(sheet).toBeVisible();
  });

  // A flow has the map to itself, so the tab bar cannot swap the page hidden
  // under it, with a pointer or the keyboard. The topo box pick has a Cancel,
  // which Back is. Mutation: drop `inert` from NavRail's narrow <nav> (the tab
  // press then swaps the page mid-flow); drop `cancelTopoBox` from the map's
  // `onBboxCancelled` (there is then no way out but the area).
  test("a topo box pick leaves the tab bar inert, and Cancel and Back both end it", async ({
    page,
  }) => {
    await start(page);
    // The dialog draws no area on a phone ("easier on a bigger screen"), so the
    // pick is armed wide and the window narrowed under it, as a rotation would.
    const arm = async (first: boolean) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const dialog = page.locator("dialog[open]");
      // The dialog comes back where it was (the instructions), so only the
      // first arming opens it.
      if (first) {
        await page.getByRole("button", { name: "Tools", exact: true }).click();
        await page.getByRole("button", { name: /^Sharpen an area/ }).click();
        await dialog
          .getByRole("button", {
            name: "Haven't got one? Order LiDAR from ELVIS",
          })
          .click();
      }
      await dialog.getByRole("button", { name: "Draw the area" }).click();
      await expect(dialog).toBeHidden();
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.getByText(/(Tap|Click) to set a corner/)).toBeVisible();
    };
    const dialog = page.locator("dialog[open]");

    await arm(true);
    await expectNavDimmed(page);
    await tabs(page).getByRole("button", { name: "Places" }).click({
      force: true,
    });
    await expect(page.locator("#panel")).toHaveCount(0);
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toBeVisible();
    await expect(tabs(page)).not.toHaveAttribute("inert");
    await arm(false);
    await back(page);
    await expect(dialog).toBeVisible();
    await expect(page.getByText(/(Tap|Click) to set a corner/)).toBeHidden();
  });

  test("drawing a filter area leaves the tab bar inert", async ({ page }) => {
    await start(page);
    await tabs(page).getByRole("button", { name: "Places" }).click();
    const places = aside(page, "Places");
    await places
      .getByRole("button", { name: /Sort and filter|Filter/ })
      .first()
      .click();
    await places
      .getByRole("region", { name: "Sort and filter" })
      .getByRole("button", { name: "Draw on map" })
      .click();
    await expectNavDimmed(page);
    await back(page);
    await expect(tabs(page)).not.toHaveAttribute("inert");
  });

  // The docked point panel is a sheet over the map: Back closes it, as Escape.
  // Mutation: drop `useBackLayer` from `Popover`.
  test("Back closes the map's point panel and stays on the Map", async ({
    page,
  }) => {
    await start(page);
    await page.locator("canvas.maplibregl-canvas").focus();
    await page.keyboard.press("Enter");
    const panel = page.getByRole("dialog", { name: "This point" });
    await expect(panel).toBeVisible();

    await back(page);
    await expect(panel).toHaveCount(0);
    expect(page.url()).toContain("localhost");
    await expect(page.getByRole("button", { name: "Zoom in" })).toBeVisible();
  });

  test("with nothing open a Back leaves, as ever", async ({ page }) => {
    await page.goto("about:blank");
    await start(page);
    await tabs(page).getByRole("button", { name: "Places" }).click();
    await back(page);
    await expect(page.locator("#panel")).toHaveCount(0);
    expect(page.url()).toContain("localhost");

    await back(page);
    expect(page.url()).toBe("about:blank");
  });
});

test.describe("at desk width", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  // Mutation: register the layers whatever the width (drop the `narrow` test in
  // `useBackLayer`).
  test("pages and dialogs add no history entries", async ({ page }) => {
    await start(page);
    const length = await page.evaluate(() => history.length);
    await page.getByRole("button", { name: "Places", exact: true }).click();
    await aside(page, "Places")
      .getByRole("button", { name: SEED_NAMES.claustral, exact: true })
      .click();
    await expect(aside(page, SEED_NAMES.claustral)).toBeVisible();
    expect(await page.evaluate(() => history.length)).toBe(length);
    expect(await page.evaluate(() => history.state)).toBeNull();
  });
});

// Escape undoes one layer: a first corner placed, then the flow. App's Escape
// now covers every map flow, so the box's own press must not reach it too.
// Mutation: drop `event.preventDefault()` (or the capture phase) in
// `useBoxDraw`'s Escape: one press then ends the flow with the corner.
test.describe("Escape in a box flow, at desk width", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("clears the first corner, and the next press ends the flow", async ({
    page,
  }) => {
    await start(page);
    await page.getByRole("button", { name: "Places", exact: true }).click();
    const places = aside(page, "Places");
    await places
      .getByRole("button", { name: /Sort and filter|Filter/ })
      .first()
      .click();
    await places
      .getByRole("region", { name: "Sort and filter" })
      .getByRole("button", { name: "Draw on map" })
      .click();
    const cancel = page.getByRole("button", { name: "Cancel", exact: true });
    await expect(cancel).toBeVisible();

    const corner = page.locator('#map div[style*="dashed"]');
    const canvas = (await page
      .locator("canvas.maplibregl-canvas")
      .boundingBox())!;
    await page.mouse.click(canvas.x + 700, canvas.y + 300);
    await expect(corner).toHaveCount(1);

    await page.keyboard.press("Escape");
    await expect(corner).toHaveCount(0);
    await expect(cancel).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(cancel).toBeHidden();
  });

  // Layers can be opened mid-flow; its Escape is its own. Mutation: drop the
  // `KEYS_OF_ITS_OWN` return from `useBoxDraw`'s Escape: the capture-phase press
  // clears the corner and prevents the press Layers was to hear.
  test("closes Layers opened over a placed corner and keeps the corner", async ({
    page,
  }) => {
    await start(page);
    await page.getByRole("button", { name: "Places", exact: true }).click();
    const places = aside(page, "Places");
    await places
      .getByRole("button", { name: /Sort and filter|Filter/ })
      .first()
      .click();
    await places
      .getByRole("region", { name: "Sort and filter" })
      .getByRole("button", { name: "Draw on map" })
      .click();
    const corner = page.locator('#map div[style*="dashed"]');
    const canvas = (await page
      .locator("canvas.maplibregl-canvas")
      .boundingBox())!;
    await page.mouse.click(canvas.x + 700, canvas.y + 300);
    await expect(corner).toHaveCount(1);

    await page.getByRole("button", { name: "Layers", exact: true }).click();
    const layers = page.getByRole("dialog", { name: "Map layers" });
    await expect(layers).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(layers).toBeHidden();
    await expect(corner).toHaveCount(1);
  });
});
