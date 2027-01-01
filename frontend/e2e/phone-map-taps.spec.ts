import { test, expect, type Locator, type Page } from "./__fixtures__/test";
import type { Map as MapLibreMap } from "maplibre-gl";
import {
  bring,
  fitPlace,
  fitWay,
  loadedMap as loaded,
  mapSettled,
  whereIs,
} from "./__fixtures__/mapPress";
import { SEED_NAMES } from "../../api/prisma/seedNames";

// A press on a pin or a line at phone width opens its verbs in a docked panel,
// as Logjam GPS's options sheets do; on a desk it opens the page, as ever.

const PHONE = { width: 390, height: 844 };

const verbs = (sheet: Locator) =>
  sheet
    .locator("[data-verb]")
    .evaluateAll((rows) => rows.map((row) => row.textContent ?? ""));

const PIN_LAYERS = ["place-hit"];

test.describe("at phone width", () => {
  test.use({ viewport: PHONE });

  // Mutation: have `selectPlace` open the page on a phone (the old behaviour)
  // and no sheet appears; build the list from the page surface and Open is gone.
  test("a press on my pin opens its verbs, Open first, and the pin stays above the sheet", async ({
    page,
  }) => {
    await loaded(page);
    const pin = await bring(page, PIN_LAYERS, SEED_NAMES.claustral, 760);
    await page.mouse.click(pin.x, pin.y);
    const sheet = page.getByRole("dialog", { name: SEED_NAMES.claustral });
    await expect(sheet).toBeVisible();
    const list = await verbs(sheet);
    expect(list[0]).toBe("Open place");
    expect(list).toContain("Edit place");
    expect(list).toContain("Delete place");
    // It sits on the tab bar, inside the phone.
    const box = (await sheet.boundingBox())!;
    const tabs = (await page
      .getByRole("navigation", { name: "Pages" })
      .boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(tabs.y + 1);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(PHONE.width);
    // The pin was low on the screen, under where the sheet is: the map eased up.
    await expect
      .poll(async () => (await whereIs(page, pin.lng, pin.lat)).y)
      .toBeLessThan(box.y);

    await sheet.getByRole("button", { name: "Open place" }).click();
    await expect(sheet).toBeHidden();
    await expect(
      page.getByRole("complementary", { name: SEED_NAMES.claustral }),
    ).toBeVisible();
  });

  // Mutation: drop `setPlaceVerbRequest` from `openPlaceFrom` and Edit opens
  // the place with no form.
  test("Edit from a pin opens the place's page with the form over it", async ({
    page,
  }) => {
    await loaded(page);
    const pin = await bring(page, PIN_LAYERS, SEED_NAMES.claustral, 500);
    await page.mouse.click(pin.x, pin.y);
    await page
      .getByRole("dialog", { name: SEED_NAMES.claustral })
      .getByRole("button", { name: "Edit place" })
      .click();
    await expect(page.getByRole("dialog", { name: /Edit/ })).toBeVisible();
    await expect(page.locator("#panel")).toBeAttached();
  });

  // Mutation: offer every pin the owner's list.
  test("a place shared with me offers a copy and neither Edit nor Delete", async ({
    page,
  }) => {
    await loaded(page);
    await fitPlace(page, SEED_NAMES.coinSlot);
    const pin = await bring(
      page,
      ["shared-place-hit"],
      SEED_NAMES.coinSlot,
      600,
    );
    await page.mouse.click(pin.x, pin.y);
    const sheet = page.getByRole("dialog", { name: SEED_NAMES.coinSlot });
    await expect(sheet).toBeVisible();
    const list = await verbs(sheet);
    expect(list[0]).toBe("Open place");
    expect(list).toContain("Save a copy");
    expect(list).not.toContain("Edit place");
    expect(list).not.toContain("Delete place");
  });

  for (const [what, name, layers, first, has, lacks] of [
    [
      "route",
      SEED_NAMES.kanangraWalkIn,
      ["routes-hit"],
      "Open",
      "Edit points",
      "",
    ],
    [
      "track",
      SEED_NAMES.bellCreekTrack,
      ["standalone-tracks-hit"],
      "Open",
      "Log a trip",
      "Edit points",
    ],
    [
      "import",
      SEED_NAMES.duFaurImport,
      ["standalone-tracks-hit"],
      "Open",
      "Download",
      "Edit points",
    ],
  ] as const) {
    // Mutation: have `selectRoute`/`selectTrack` open the page on a phone.
    test(`a press on ${what} ${name} opens its verbs, Open first`, async ({
      page,
    }) => {
      await loaded(page);
      await fitWay(page, name);
      // A route's line carries no name: the map is fitted to this one.
      const spot = await bring(
        page,
        [...layers],
        layers[0] === "routes-hit" ? null : name,
        700,
      );
      await page.mouse.click(spot.x, spot.y);
      const sheet = page.getByRole("dialog", { name });
      await expect(sheet).toBeVisible();
      const list = await verbs(sheet);
      expect(list[0]).toBe(first);
      expect(list).toContain(has);
      if (lacks) expect(list).not.toContain(lacks);
      const box = (await sheet.boundingBox())!;
      await expect
        .poll(async () => (await whereIs(page, spot.lng, spot.lat)).y)
        .toBeLessThan(box.y);

      await sheet.getByRole("button", { name: first, exact: true }).click();
      await expect(
        page.locator("#panel").getByRole("heading", { name }),
      ).toBeVisible();
    });
  }

  // Mutation: drop the `runFileVerb` line from the pin sheet's verbs in
  // App.tsx, and Export opens the route's page.
  test("Export from a route's sheet saves the file and opens no page", async ({
    page,
  }) => {
    await loaded(page);
    const name = SEED_NAMES.kanangraWalkIn;
    await fitWay(page, name);
    const spot = await bring(page, ["routes-hit"], null, 700);
    await page.mouse.click(spot.x, spot.y);
    const saved = page.waitForEvent("download");
    await page
      .getByRole("dialog", { name })
      .getByRole("button", { name: "Export as GPX" })
      .click();
    expect((await saved).suggestedFilename()).toMatch(/\.gpx$/);
    await expect(page.locator("#panel")).not.toBeAttached();
  });

  // Mutation: drop `pressClosedGauge` from `openPress`: the press that closes
  // the panel (on pointerdown) then opens it again on its click.
  test("pressing the pin again closes its panel", async ({ page }) => {
    await loaded(page);
    const pin = await bring(page, PIN_LAYERS, SEED_NAMES.claustral, 500);
    await page.mouse.click(pin.x, pin.y);
    const sheet = page.getByRole("dialog", { name: SEED_NAMES.claustral });
    await expect(sheet).toBeVisible();
    const now = await whereIs(page, pin.lng, pin.lat);
    await page.mouse.click(now.x, now.y);
    await expect(sheet).toBeHidden();
    await page.waitForTimeout(700);
    await expect(sheet).toBeHidden();
  });

  // Mutation: open the panel before the flight lands: it closes on the map's
  // first move, and a search hit shows nothing.
  test("a search hit flies to the place and opens its panel", async ({
    page,
  }) => {
    await loaded(page);
    await page.getByRole("combobox").first().fill(SEED_NAMES.claustral);
    await page
      .getByRole("option", { name: new RegExp(SEED_NAMES.claustral) })
      .first()
      .click();
    const sheet = page.getByRole("dialog", { name: SEED_NAMES.claustral });
    await expect(sheet).toBeVisible({ timeout: 10_000 });
    expect((await verbs(sheet))[0]).toBe("Open place");
  });

  // Mutation: let the page cover the map without closing the sheet.
  test("the sheet closes when a tab opens a page", async ({ page }) => {
    await loaded(page);
    const pin = await bring(page, PIN_LAYERS, SEED_NAMES.claustral, 500);
    await page.mouse.click(pin.x, pin.y);
    const sheet = page.getByRole("dialog", { name: SEED_NAMES.claustral });
    await expect(sheet).toBeVisible();
    await page.getByRole("button", { name: "Places", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(sheet).toBeHidden();
    await page.getByRole("button", { name: "Map", exact: true }).click();
    await expect(sheet).toBeHidden();
  });
});

test.describe("on a touch screen", () => {
  test.use({ viewport: PHONE, hasTouch: true, isMobile: true });

  type Finger = { x: number; y: number };

  /** Two fingers either side of the map's middle, taken through `steps` of
   *  half their separation (px) and the angle between them (degrees). */
  async function twoFingers(page: Page, steps: [number, number][]) {
    const cdp = await page.context().newCDPSession(page);
    const at = ([half, degrees]: [number, number]): Finger[] => {
      const turn = (degrees * Math.PI) / 180;
      const [dx, dy] = [half * Math.cos(turn), half * Math.sin(turn)];
      return [
        { x: 195 + dx, y: 400 + dy },
        { x: 195 - dx, y: 400 - dy },
      ];
    };
    const send = (type: "touchStart" | "touchMove", step: [number, number]) =>
      cdp.send("Input.dispatchTouchEvent", { type, touchPoints: at(step) });
    await send("touchStart", steps[0]!);
    for (let i = 1; i < steps.length; i++) {
      const [from, to] = [steps[i - 1]!, steps[i]!];
      for (let part = 1; part <= 10; part++)
        await send("touchMove", [
          from[0] + ((to[0] - from[0]) * part) / 10,
          from[1] + ((to[1] - from[1]) * part) / 10,
        ]);
    }
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await mapSettled(page);
  }

  const camera = (page: Page) =>
    page.evaluate(() => {
      const map = (window as unknown as { __map: MapLibreMap }).__map;
      return { zoom: map.getZoom(), bearing: map.getBearing() };
    });

  // Mutation: drop `lockRotationWhilePinching(map)` from Map.tsx.
  test("a pinch that drifts round does not turn the map", async ({ page }) => {
    await loaded(page);
    const before = await camera(page);
    await twoFingers(page, [
      [60, 0],
      [100, 0],
      [140, 40],
    ]);
    const after = await camera(page);
    expect(after.zoom).toBeGreaterThan(before.zoom + 0.5);
    expect(after.bearing).toBe(before.bearing);
  });

  // Mutation: compare the turn with the fingers' spread now, not its peak.
  test("a pinch out and back does not turn the map either", async ({
    page,
  }) => {
    await loaded(page);
    const before = await camera(page);
    await twoFingers(page, [
      [60, 0],
      [140, 0],
      [62, 35],
    ]);
    expect((await camera(page)).bearing).toBe(before.bearing);
  });

  // Mutation: hold the turn whenever `_touchZoom.isActive()`.
  test("a twist whose fingers drift apart first still turns it", async ({
    page,
  }) => {
    await loaded(page);
    const before = await camera(page);
    await twoFingers(page, [
      [75, 0],
      [85, 8],
      [80, 60],
    ]);
    const after = await camera(page);
    expect(Math.abs(after.bearing - before.bearing)).toBeGreaterThan(20);
  });

  // Mutation: call `disableRotation()` on the map instead.
  test("a twist still turns it", async ({ page }) => {
    await loaded(page);
    const before = await camera(page);
    await twoFingers(page, [
      [100, 0],
      [100, 60],
    ]);
    const after = await camera(page);
    expect(Math.abs(after.bearing - before.bearing)).toBeGreaterThan(20);
  });

  // Mutation: drop `<PortraitNotice />` from main.tsx, or its stylesheet's
  // `visibility: hidden` rule; or drop `:not(:has(:fullscreen))` there, and a
  // video watched fullscreen goes black.
  test("held sideways it asks to be turned, and keeps the page for when it is", async ({
    page,
  }) => {
    await loaded(page);
    await page.getByRole("button", { name: "Places", exact: true }).click();
    const notice = page.getByText("Turn your phone upright to use Logjam Web.");
    const panel = page.locator("aside#panel");
    await expect(panel).toBeVisible();
    await expect(notice).toBeHidden();
    await panel.evaluate((el) => el.setAttribute("data-same", ""));
    await page.setViewportSize({ width: PHONE.height, height: PHONE.width });
    await expect(notice).toBeVisible();
    await expect(panel).toBeHidden();
    await expect(page.locator("canvas.maplibregl-canvas")).toBeHidden();
    await panel.evaluate((el) => el.requestFullscreen());
    await expect(panel).toBeVisible();
    await page.evaluate(() => document.exitFullscreen());
    await expect(panel).toBeHidden();
    await page.setViewportSize(PHONE);
    await expect(notice).toBeHidden();
    await expect(page.locator("aside#panel[data-same]")).toBeVisible();
  });

  // Mutation: drop `max-height` from PHONE_LANDSCAPE.
  test("a tablet held sideways is not asked to turn", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 650 });
    await loaded(page);
    await expect(
      page.getByText("Turn your phone upright to use Logjam Web."),
    ).toBeHidden();
    await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible();
  });
});

test.describe("at desktop width", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("a press on a pin opens the page, with no sheet", async ({ page }) => {
    await loaded(page);
    const pin = await bring(page, PIN_LAYERS, SEED_NAMES.claustral, 450);
    await page.mouse.click(pin.x, pin.y);
    await expect(
      page.getByRole("complementary", { name: SEED_NAMES.claustral }),
    ).toBeVisible();
    await expect(
      page.getByRole("dialog", { name: SEED_NAMES.claustral }),
    ).toHaveCount(0);
  });
});
