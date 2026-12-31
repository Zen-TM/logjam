import { expect, test, type Page } from "./__fixtures__/test";
import { MAP_TERRAIN, SHARPEN_OFF_REASON } from "@logjam/shared";
import { stubMaster } from "./__fixtures__/stubMaster";

// Sharpening follows the region the map shows: its portal in the dialog, and
// "Not available here" at every entry point where the region has none. The
// simulated regions are switched on from the page (LOGJAM_SIM_REGIONS, which
// shared reads when it loads), because a prod region list has no region
// without sharpening to look at. Local dev only: it needs the fake-auth
// server, and the switch must never reach a deployed site.
test.skip(
  !(process.env.E2E_BASE_URL ?? "http://localhost:5173").startsWith(
    "http://localhost",
  ),
  "needs the fake-auth dev server",
);

const view = (lat: number, lng: number) =>
  JSON.stringify({ lat, lng, zoom: 11, bearing: 0, pitch: 0 });
const ZION = view(37.285, -112.945);
const MAKARORA = view(-44.055, 169.25);
const SYDNEY = view(-33.87, 151.21);
const QUEENSTOWN = view(-45.03, 168.66);

async function openAt(page: Page, mapView: string, sim: boolean) {
  await stubMaster(page);
  await page.addInitScript(
    ([stored, simulated]) => {
      if (simulated)
        (globalThis as { LOGJAM_SIM_REGIONS?: boolean }).LOGJAM_SIM_REGIONS =
          true;
      // The portal opens in a tab; record the address instead of loading it.
      (window as { opened?: string }).opened = undefined;
      window.open = (url) => {
        (window as { opened?: string }).opened = String(url);
        return null;
      };
      if (localStorage.getItem("logjam.mapView") === null)
        localStorage.setItem("logjam.mapView", stored!);
    },
    [mapView, sim] as const,
  );
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Zoom in" })).toBeEnabled({
    timeout: 30_000,
  });
}

const trayTool = (page: Page) =>
  page
    .getByRole("group", { name: "Tools" })
    .getByRole("button", { name: /^Sharpen an area/ });

async function openTray(page: Page) {
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  return trayTool(page);
}

// Mutation: pass `offer={sharpenOfferFor(null, null)}` to TopoDialog in App.tsx, and
// the dialog names ELVIS over Zion.
test("over a region whose portal has no errand, the dialog names it and gives its link", async ({
  page,
}) => {
  await openAt(page, ZION, true);
  const tool = await openTray(page);
  await expect(tool).not.toHaveAttribute("aria-disabled", "true");
  await tool.click();
  const dialog = page.locator("dialog[open]");
  await expect(
    dialog.getByText(
      "Drop your USGS ZIP here, or select it in your file system.",
    ),
  ).toBeVisible();
  await expect(dialog.getByText(/ELVIS/)).toHaveCount(0);
  await dialog
    .getByRole("button", { name: "Haven't got one? Get LiDAR from USGS" })
    .click();
  await expect(
    dialog.getByRole("heading", { name: "Getting LiDAR from USGS" }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Open the USGS portal" }).click();
  expect(
    await page.evaluate(() => (window as { opened?: string }).opened),
  ).toBe("https://apps.nationalmap.gov/lidar-explorer/");
});

// Mutation: leave `unavailable` out of the `sharpen` tool in App.tsx, or
// `sharpenOff` out of the Sharpened areas view in LayersPopover.tsx, and the
// entry point over Makarora opens a dialog with nothing to offer; change
// `.trayItem:not([aria-disabled="true"])` in MapChrome.module.css to
// `.trayItem`, and the tool answers a pointer.
test("over a region with no sharpening, the entry points say so and open nothing", async ({
  page,
}) => {
  await openAt(page, MAKARORA, true);
  const tool = await openTray(page);
  await expect(tool).toHaveAttribute("aria-disabled", "true");
  await expect(tool).toHaveAccessibleName(
    `Sharpen an area ${MAP_TERRAIN.copy.notHere}`,
  );
  // Nothing that cannot run answers a pointer (shared/DESIGN.md §4).
  await expect(tool).toHaveCSS("cursor", "default");
  // Playwright will not click what aria-disabled marks: the press is the point.
  await tool.click({ force: true });
  await expect(page.getByRole("tooltip")).toHaveText(
    SHARPEN_OFF_REASON["already-fine"],
  );
  await expect(page.locator("dialog[open]")).toHaveCount(0);

  await page.getByRole("button", { name: "Layers", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Map layers" })
    .getByRole("radio", { name: "Terrain" })
    .click();
  await page.getByRole("button", { name: /^Sharpened areas/ }).click();
  const make = page.getByRole("button", { name: "Sharpen an area" });
  await expect(make).toHaveAttribute("aria-disabled", "true");
  await make.click({ force: true });
  await expect(page.getByRole("tooltip")).toHaveText(
    `${MAP_TERRAIN.copy.notHere}. ${SHARPEN_OFF_REASON["already-fine"]}`,
  );
  await expect(page.locator("dialog[open]")).toHaveCount(0);
});

// Mutation: in shared/src/sharpen.ts change `(region ?? WORLD).sharpen` to
// `(region ?? REGIONS[0]!).sharpen`, and the map wholly outside New South
// Wales opens the ELVIS dialog, whose job the worker would refuse.
test("with the map wholly outside New South Wales, and no switch, the entry says so", async ({
  page,
}) => {
  await openAt(page, QUEENSTOWN, false);
  const tool = await openTray(page);
  await expect(tool).toHaveAccessibleName(
    `Sharpen an area ${MAP_TERRAIN.copy.notHere}`,
  );
  await tool.click({ force: true });
  await expect(page.getByRole("tooltip")).toHaveText(
    SHARPEN_OFF_REASON["no-lidar"],
  );
  await expect(page.locator("dialog[open]")).toHaveCount(0);
});

// A link to a job that exists is judged by the job, whatever the map shows:
// the completion email's opens Sharpened areas, where a finished area is
// listed, and the failure email's opens the sharpen dialog, which a failed job
// is not listed in. "Not available here" belongs to starting a new sharpen. The
// job the link names is made up here.
const SYDNEY_FOOTPRINT = {
  type: "Polygon",
  coordinates: [
    [
      [150.2, -33.8],
      [150.3, -33.8],
      [150.3, -33.7],
      [150.2, -33.7],
      [150.2, -33.8],
    ],
  ],
};

async function openLink(
  page: Page,
  job: { status: "complete" | "failed"; footprint: unknown },
  mapView: string,
  sim: boolean,
) {
  await page.route(/\/topo-jobs\/job-from-link$/, (route) =>
    route.fulfill({
      json: {
        id: "job-from-link",
        name: "Made-up gully",
        tileCount: 1,
        estimatedSeconds: null,
        layerOptions: null,
        errorMessage: job.status === "failed" ? "It failed." : null,
        createdAt: "2026-11-01T00:00:00.000Z",
        updatedAt: "2026-11-01T00:00:00.000Z",
        s3OutputKeys: null,
        syncRole: "owner",
        ...job,
      },
    }),
  );
  await stubMaster(page);
  await page.addInitScript(
    ([stored, simulated]) => {
      if (simulated)
        (globalThis as { LOGJAM_SIM_REGIONS?: boolean }).LOGJAM_SIM_REGIONS =
          true;
      localStorage.setItem("logjam.mapView", stored!);
    },
    [mapView, sim] as const,
  );
  await page.goto("/?topoJob=job-from-link");
}

const ELVIS_DROP =
  "Drop your ELVIS ZIP here, or select it in your file system.";

// Mutation: in App.tsx's link handler replace `setLayersOpen(true)` with
// `setShowTopo(true)`, and the link opens the sharpen form in place of the
// list its finished area is in.
test("a completion link opens Sharpened areas, whatever ground the map shows", async ({
  page,
}) => {
  await openLink(
    page,
    { status: "complete", footprint: SYDNEY_FOOTPRINT },
    QUEENSTOWN,
    false,
  );
  await expect(
    page.getByRole("dialog", { name: "Sharpened areas" }),
  ).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("dialog[open]")).toHaveCount(0);
});

// A failed job has no footprint, and is not in Sharpened areas. Mutation: in
// App.tsx's link handler drop the `job.status === "complete"` test so every
// link opens Sharpened areas, and a failure link opens a list its job is not
// in. Or in shared/src/sharpen.ts change `regions.find((r) => r.sharpen.mode === "upload")`
// in `sharpenOfferForJob` to `null`, and a failure link over Queenstown opens
// the off state.
test("a failure link, whose job has no footprint, opens the dialog over ground the map's region cannot sharpen", async ({
  page,
}) => {
  await openLink(
    page,
    { status: "failed", footprint: null },
    QUEENSTOWN,
    false,
  );
  const dialog = page.locator("dialog[open]");
  await expect(dialog.getByText(ELVIS_DROP)).toBeVisible({ timeout: 30_000 });
  await expect(dialog.getByText(MAP_TERRAIN.copy.notHere)).toHaveCount(0);
});

// A failure link opens the dialog, as it always did. Mutation: delete
// `setTopoJobOffer(null);` from `onSelectBbox` in App.tsx, and Sharpen an area
// from Layers, after drawing was started from the link's dialog, is judged by
// the link's job and names ELVIS over Zion.
test("a link's job does not decide the dialog once the user goes off to draw an area", async ({
  page,
}) => {
  await openLink(page, { status: "failed", footprint: null }, ZION, true);
  const dialog = page.locator("dialog[open]");
  await expect(dialog.getByText(ELVIS_DROP)).toBeVisible({ timeout: 30_000 });
  await dialog
    .getByRole("button", { name: "Haven't got one? Order LiDAR from ELVIS" })
    .click();
  await dialog.getByRole("button", { name: "Draw the area" }).click();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await page.getByRole("button", { name: "Layers", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Map layers" })
    .getByRole("radio", { name: "Terrain" })
    .click();
  await page.getByRole("button", { name: /^Sharpened areas/ }).click();
  await page.getByRole("button", { name: "Sharpen an area" }).click();
  // The dialog comes back in the sub-view it was left in.
  await expect(
    page
      .locator("dialog[open]")
      .getByRole("heading", { name: "Getting LiDAR from USGS" }),
  ).toBeVisible();
});

// Mutation: rename NSW's portal in shared/src/regions.ts, and prod's one
// region reads differently.
test("over New South Wales, with no switch, it reads as it always did", async ({
  page,
}) => {
  await openAt(page, SYDNEY, false);
  const tool = await openTray(page);
  await expect(tool).not.toHaveAttribute("aria-disabled", "true");
  await expect(tool).toHaveAccessibleName("Sharpen an area");
  await expect(tool).toHaveCSS("cursor", "pointer");
  await tool.click();
  const dialog = page.locator("dialog[open]");
  await expect(
    dialog.getByText(
      "Drop your ELVIS ZIP here, or select it in your file system.",
    ),
  ).toBeVisible();
  await dialog
    .getByRole("button", { name: "Haven't got one? Order LiDAR from ELVIS" })
    .click();
  await expect(
    dialog.getByRole("heading", { name: "Getting LiDAR from ELVIS" }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Open the ELVIS portal" }).click();
  expect(
    await page.evaluate(() => (window as { opened?: string }).opened),
  ).toBe("https://elevation.fsdf.org.au/");
});
