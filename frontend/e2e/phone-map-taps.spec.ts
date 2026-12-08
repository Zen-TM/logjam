import { test, expect, type Locator, type Page } from "@playwright/test";

// A press on a pin or a line at phone width opens its verbs in a docked panel,
// as Logjam GPS's options sheets do; on a desk it opens the page, as ever.

const PHONE = { width: 390, height: 844 };

/** The map and the one thing it draws under a name, found through React: the
 *  app keeps no handle on the map for tests, and a canvas has no elements. */
async function loaded(page: Page) {
  await page.goto("/");
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByRole("button", { name: "Zoom in" })).toBeEnabled();
  await page.evaluate(() => {
    const el = document.querySelector(".maplibregl-map")!.parentElement!;
    const key = Object.keys(el).find((k) => k.startsWith("__reactFiber"))!;
    // oxlint-disable-next-line typescript/no-explicit-any
    let fiber: any = (el as any)[key];
    while (fiber) {
      for (let hook = fiber.memoizedState; hook; hook = hook.next) {
        const ref = hook.memoizedState;
        if (ref?.current?.queryRenderedFeatures) {
          // oxlint-disable-next-line typescript/no-explicit-any
          (window as any).__map = ref.current;
          return;
        }
      }
      fiber = fiber.return;
    }
    throw new Error("no map");
  });
}

const settled = (page: Page) =>
  page.waitForFunction(() => {
    // oxlint-disable-next-line typescript/no-explicit-any
    const map = (window as any).__map;
    return map.loaded() && !map.isMoving();
  });

/** Put what the layer draws under `name` at `y` (px down the viewport), at a
 *  zoom where it can be pressed, and say where on the page that is. A pin is
 *  pressed on its dot; a line at its middle vertex. */
async function bring(
  page: Page,
  layers: string[],
  name: string | null,
  y: number,
) {
  // The feature drawn under the name, and where on it to press: a pin's own
  // spot, or a vertex of a line with no pin within a finger's reach.
  const pick = () =>
    page.evaluate(
      ([layers, name]) => {
        // oxlint-disable-next-line typescript/no-explicit-any
        const map = (window as any).__map;
        const found = map
          .queryRenderedFeatures({
            layers: layers.filter((l) => map.getLayer(l)),
          })
          // oxlint-disable-next-line typescript/no-explicit-any
          .filter((f: any) => name === null || f.properties.name === name);
        if (found.length === 0) return null;
        const g = found[0].geometry;
        if (g.type === "Point") return g.coordinates as [number, number];
        const pins = ["place-hit", "shared-place-hit"].filter((l) =>
          map.getLayer(l),
        );
        // oxlint-disable-next-line typescript/no-explicit-any
        const clear = (c: [number, number]) => {
          const p = map.project(c);
          return (
            map.queryRenderedFeatures(
              [
                [p.x - 30, p.y - 30],
                [p.x + 30, p.y + 30],
              ],
              { layers: pins },
            ).length === 0
          );
        };
        // oxlint-disable-next-line typescript/no-explicit-any
        const all = found.flatMap((f: any) => f.geometry.coordinates);
        const middle = all[Math.floor(all.length / 2)];
        return (all.find(clear) ?? middle) as [number, number];
      },
      [layers, name] as const,
    );
  let at: [number, number] | null = null;
  await expect
    .poll(async () => (at = await pick()), { message: `${name} is drawn` })
    .not.toBeNull();
  // At a zoom where lines are apart, then look again: a line is clipped to
  // the tiles in view.
  await page.evaluate(([lng, lat]) => {
    // oxlint-disable-next-line typescript/no-explicit-any
    const map = (window as any).__map;
    map.jumpTo({ center: [lng, lat], zoom: Math.max(map.getZoom(), 12) });
  }, at!);
  await settled(page);
  at = (await pick()) ?? at;
  return page.evaluate(
    ([lng, lat, y]) => {
      // oxlint-disable-next-line typescript/no-explicit-any
      const map = (window as any).__map;
      map.jumpTo({ center: [lng, lat] });
      const p = map.project([lng, lat]);
      map.panBy([0, p.y - y], { animate: false });
      const rect = map.getContainer().getBoundingClientRect();
      const q = map.project([lng, lat]);
      return { x: rect.left + q.x, y: rect.top + q.y, lng, lat };
    },
    [at![0], at![1], y] as const,
  );
}

/** Where the point sits now, in page pixels. */
async function whereIs(page: Page, lng: number, lat: number) {
  await settled(page);
  return page.evaluate(
    ([lng, lat]) => {
      // oxlint-disable-next-line typescript/no-explicit-any
      const map = (window as any).__map;
      const rect = map.getContainer().getBoundingClientRect();
      const q = map.project([lng, lat]);
      return { x: rect.left + q.x, y: rect.top + q.y };
    },
    [lng, lat] as const,
  );
}

const verbs = (sheet: Locator) =>
  sheet
    .locator("[data-verb]")
    .evaluateAll((rows) => rows.map((row) => row.textContent ?? ""));

/** A way is found on the map only where it is drawn, so open its page once to
 *  fit the map to it, then come back to the Map. */
async function fitWay(page: Page, name: string) {
  await page.getByRole("button", { name: "Ways", exact: true }).click();
  await page
    .locator("[data-way-key]")
    .filter({ hasText: name })
    .first()
    .locator("[data-row-open]")
    .click();
  await settled(page);
  await page.getByRole("button", { name: "Map", exact: true }).click();
  await expect(page.locator("#panel")).toHaveCount(0);
}

/** A place is drawn only where the map is, so open its page once to fly there,
 *  then come back to the Map. */
async function fitPlace(page: Page, name: string) {
  await page.getByRole("button", { name: "Places", exact: true }).click();
  await page
    .locator("[data-place-id]")
    .filter({ hasText: name })
    .first()
    .locator("[data-row-open]")
    .click();
  await settled(page);
  await page.getByRole("button", { name: "Map", exact: true }).click();
  await expect(page.locator("#panel")).toHaveCount(0);
}

const PIN_LAYERS = ["place-hit"];
const LINE_LAYERS = ["routes-hit", "standalone-tracks-hit", "place-tracks-hit"];

test.describe("at phone width", () => {
  test.use({ viewport: PHONE });

  // Mutation: have `selectPlace` open the page on a phone (the old behaviour)
  // and no sheet appears; build the list from the page surface and Open is gone.
  test("a press on my pin opens its verbs, Open first, and the pin stays above the sheet", async ({
    page,
  }) => {
    await loaded(page);
    const pin = await bring(page, PIN_LAYERS, "Claustral Canyon", 760);
    await page.mouse.click(pin.x, pin.y);
    const sheet = page.getByRole("dialog", { name: "Claustral Canyon" });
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
    await page.screenshot({ path: "/tmp/claude-1000/w7-own-pin.png" });

    await sheet.getByRole("button", { name: "Open place" }).click();
    await expect(sheet).toBeHidden();
    await expect(
      page.getByRole("complementary", { name: "Claustral Canyon" }),
    ).toBeVisible();
  });

  // Mutation: drop `setPlaceVerbRequest` from `openPlaceFrom` and Edit opens
  // the place with no form.
  test("Edit from a pin opens the place's page with the form over it", async ({
    page,
  }) => {
    await loaded(page);
    const pin = await bring(page, PIN_LAYERS, "Claustral Canyon", 500);
    await page.mouse.click(pin.x, pin.y);
    await page
      .getByRole("dialog", { name: "Claustral Canyon" })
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
    await fitPlace(page, "Coin Slot");
    const pin = await bring(page, ["shared-place-hit"], "Coin Slot", 600);
    await page.mouse.click(pin.x, pin.y);
    const sheet = page.getByRole("dialog", { name: "Coin Slot" });
    await expect(sheet).toBeVisible();
    const list = await verbs(sheet);
    expect(list[0]).toBe("Open place");
    expect(list).toContain("Save a copy");
    expect(list).not.toContain("Edit place");
    expect(list).not.toContain("Delete place");
    await page.screenshot({ path: "/tmp/claude-1000/w7-shared-pin.png" });
  });

  for (const [what, name, layers, first, has, lacks] of [
    [
      "route",
      "Kanangra tops walk in",
      ["routes-hit"],
      "Open",
      "Edit points",
      "",
    ],
    [
      "track",
      "Bell Creek, 17 May",
      ["standalone-tracks-hit"],
      "Open",
      "Log a trip",
      "Edit points",
    ],
    [
      "import",
      "Du Faur approach",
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
      await page.screenshot({ path: `/tmp/claude-1000/w7-${what}.png` });

      await sheet.getByRole("button", { name: first, exact: true }).click();
      await expect(
        page.locator("#panel").getByRole("heading", { name }),
      ).toBeVisible();
    });
  }

  // Mutation: let the page cover the map without closing the sheet.
  test("the sheet closes when a tab opens a page", async ({ page }) => {
    await loaded(page);
    const pin = await bring(page, PIN_LAYERS, "Claustral Canyon", 500);
    await page.mouse.click(pin.x, pin.y);
    const sheet = page.getByRole("dialog", { name: "Claustral Canyon" });
    await expect(sheet).toBeVisible();
    await page.getByRole("button", { name: "Places", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(sheet).toBeHidden();
    await page.getByRole("button", { name: "Map", exact: true }).click();
    await expect(sheet).toBeHidden();
  });
});

test.describe("at desktop width", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("a press on a pin opens the page, with no sheet", async ({ page }) => {
    await loaded(page);
    const pin = await bring(page, PIN_LAYERS, "Claustral Canyon", 450);
    await page.mouse.click(pin.x, pin.y);
    await expect(
      page.getByRole("complementary", { name: "Claustral Canyon" }),
    ).toBeVisible();
    await expect(
      page.getByRole("dialog", { name: "Claustral Canyon" }),
    ).toHaveCount(0);
    await page.screenshot({ path: "/tmp/claude-1000/w7-desktop-pin.png" });
  });
});
