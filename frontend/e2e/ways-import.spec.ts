import { test, expect } from "./__fixtures__/test";

// A GPX file imported from the Ways list, end to end: Add → the picker → the
// stored import appears as a row, and the CSV importer is no longer offered
// there. The parse and the upload are pinned by unit tests; this is the glue
// between the picker, the API's presign/confirm and the list.
//
// Writes to the account, then takes it back: the case ends by deleting the
// import (also when an assertion fails). Deleting leaves a sync tombstone, so
// a local integration run after this spec needs a re-seed (`_globalSetup.ts`).
//
// Mutation that turns it red: pointing RoutesPanel's import back at the CSV
// importer (the picker never opens), or dropping `origin` from the upload
// (the API refuses a standalone file without one).
//
// Local only: it needs fake auth and a seeded API (frontend/AGENTS.md).
const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:5173";
test.skip(
  !baseURL.startsWith("http://localhost"),
  "needs the local fake-auth stack",
);

test("Ways imports a GPX file as an Import row, and offers no CSV", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
  await page.getByRole("button", { name: "Ways", exact: true }).click();

  await page.getByRole("button", { name: /^Add/ }).first().click();
  await expect(page.getByRole("menuitem", { name: /CSV/ })).toHaveCount(0);
  // The menu entry opens the picker, whose file goes through the same input.
  const chooser = page.waitForEvent("filechooser");
  await page
    .getByRole("menuitem", { name: "Import GPX, KML or GeoJSON" })
    .click();
  await (await chooser).setFiles(
    new URL("./__fixtures__/made-up-ridge.gpx", import.meta.url).pathname,
  );

  const row = page.locator('[data-way-kind="import"]', {
    hasText: "Made-up ridge",
  });
  try {
    await expect(row).toBeVisible({ timeout: 20_000 });
    await expect(
      page.getByText("“Made-up ridge” is saved under Imports."),
    ).toBeVisible();
  } finally {
    // Take it back out of the account, whatever happened above.
    if (await row.count()) {
      await row.getByRole("button", { name: /^Actions for / }).click();
      await page.getByRole("menuitem", { name: "Delete" }).click();
      await page
        .getByRole("alertdialog")
        .getByRole("button", { name: /^Delete/ })
        .click();
      await expect(row).toHaveCount(0);
    }
  }
});

// Places' "Import a file" hands a GPX to the Ways import. Mutation: drop
// `onWayFile` in App, and nothing is saved.
test("Places' Import a file takes a GPX and says it went to Ways", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
  await page.getByRole("button", { name: "Places", exact: true }).click();
  await page.getByRole("button", { name: /^Add/ }).first().click();
  await page.getByRole("menuitem", { name: "Import a file" }).click();
  await page
    .getByRole("dialog", { name: "Import a file" })
    .locator("input[type=file]")
    // Its own name: the first case imports the fixture, maybe at this moment.
    .setInputFiles({
      name: "made-up-gully.gpx",
      mimeType: "application/gpx+xml",
      buffer: Buffer.from(
        '<gpx><trk><name>Made-up gully</name><trkseg><trkpt lat="-33.6" lon="150.3"/>' +
          '<trkpt lat="-33.61" lon="150.31"/></trkseg></trk></gpx>',
      ),
    });

  const row = page.locator('[data-way-kind="import"]', {
    hasText: "Made-up gully",
  });
  try {
    await expect(
      page.getByText("“Made-up gully” is saved in Ways, under Imports."),
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("dialog")).toHaveCount(0);
  } finally {
    await page.getByRole("button", { name: "Ways", exact: true }).click();
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: /^Actions for / }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: /^Delete/ })
      .click();
    await expect(row).toHaveCount(0);
  }
});

// The map's Layers popover ends with the same import. Mutation: point App's
// `onImportFile` back at the CSV importer, and no file chooser opens.
test("the Layers popover's Import a file opens the same picker", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
  await page.getByRole("button", { name: "Layers", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Map layers" })
    .getByRole("radio", { name: "Overlays" })
    .click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: /^Import a file/ }).click();
  const picker = await chooser;
  expect(picker.isMultiple()).toBe(false);
  await expect(page.getByRole("dialog", { name: /CSV/ })).toHaveCount(0);
});

// A first import that saves nothing must not strand a new account in an empty
// app. Saves nothing itself. Mutation: clear `importedFromOnboarding` in App's
// `onWayFile`, and the points' review closes with no welcome to go back to.
test("an onboarding import that saves nothing returns to the welcome", async ({
  page,
}) => {
  // The seeded account has Places; the welcome is for one with none.
  await page.route(/\/places(\?.*)?$/, (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: [] })
      : route.fallback(),
  );
  await page.route(/\/places\/bulk(\?.*)?$/, (route) =>
    route.fulfill({ status: 500, json: { error: "made-up failure" } }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: /^Import my own files/ }).click();
  const importer = page.getByRole("dialog", { name: "Import a file" });
  const pick = (name: string, text: string) =>
    importer.locator("input[type=file]").setInputFiles({
      name,
      mimeType: "application/gpx+xml",
      buffer: Buffer.from(text),
    });

  // Unreadable: the importer comes back.
  await pick("broken.gpx", "not a gpx");
  await expect(page.getByText(/^Importing…$/)).toHaveCount(0);
  await expect(importer).toBeVisible();

  // Points only, whose save fails: back out of that dialog.
  await pick(
    "made-up-points.gpx",
    '<gpx><wpt lat="-33.6" lon="150.3"><name>Made-up anchor</name></wpt></gpx>',
  );
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /^Import/ })
    .click();
  await page
    .getByRole("dialog", { name: "Confirm import" })
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: /^Discard/ })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Welcome to Logjam" }),
  ).toBeVisible();
});
