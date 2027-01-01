import { expect, test } from "./__fixtures__/test";
import { crc32, deflateSync } from "node:zlib";

// Weather's archives are pruned as runs age. Stubbed: the manifest is a public
// file, the first run's archives 404 the way a pruned run's would, and the
// next manifest names a run whose archives drop like a lost connection (which
// the map retries) so the bar stays ready.
//
// Mutation that turns it red: drop the `archiveGone` call from
// `handleTopoSourceUnavailable` in App.tsx, and the manifest is asked for once.
// (Map.tsx blacklists the entry as for any Terrain layer; leaving the map's
// entry list when the manifest is dropped clears that, so the new run draws.)
test("a pruned run's archive: the manifest is asked for again and the new run is drawn", async ({
  page,
}) => {
  const hour = 3_600_000;
  const start = Math.ceil(Date.now() / hour) * hour;
  const runs = [
    "runs/20261107T0000Z-20261107T0900Z/",
    "runs/20261107T0600Z-20261107T0900Z/",
  ];
  let manifests = 0;
  await page.route("**/master/weather/v1/latest.json", (route) =>
    route.fulfill({
      json: {
        format: 1,
        model: "ecmwf_ifs",
        run: new Date(start - 9 * hour).toISOString(),
        built: new Date(start - hour).toISOString(),
        anchor: new Date(start).toISOString(),
        path: runs[Math.min(manifests++, 1)],
        bounds: [139, -39.5, 156, -26],
        zoom: 5,
        steps: Array.from({ length: 24 }, (_, i) => ({
          time: new Date(start + i * hour).toISOString(),
          hours: 1,
        })),
        totals: [],
        attribution: "",
      },
    }),
  );
  await page.route("**/master/weather/v1/runs/**", (route) =>
    route.request().url().includes(runs[1])
      ? route.abort()
      : route.fulfill({ status: 404, body: "" }),
  );
  const asked = page.waitForRequest((r) => r.url().includes(runs[1]));
  await page.goto("/");
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
  await page.getByRole("button", { name: "Layers", exact: true }).click();
  const layers = page.getByRole("dialog", { name: "Map layers" });
  await layers.getByRole("radio", { name: /^Weather/ }).click();
  await layers.getByRole("switch", { name: "Show weather" }).click();
  await page.keyboard.press("Escape");
  await asked;
  expect(manifests).toBe(2);
  await expect(page.getByRole("slider")).toBeVisible();
  // Only Weather's own toast: CI serves no other Terrain archive, so a layer on
  // by default may say its file is missing too.
  await expect(
    page.getByText(/^Weather couldn't be loaded — its map file is missing/),
  ).toHaveCount(0);
});

/** A PMTiles v3 archive of one zoom 0 tile: `png`. */
function oneTileArchive(png: Buffer): Buffer {
  // One entry: tile id 0, run length 1, its length, offset 0 (stored as 1).
  const length = [];
  for (let n = png.length; ; n >>= 7) {
    length.push(n > 127 ? (n & 127) | 128 : n);
    if (n <= 127) break;
  }
  const root = Buffer.from([1, 0, 1, ...length, 1]);
  const json = Buffer.from("{}");
  const head = Buffer.alloc(127);
  head.write("PMTiles");
  head[7] = 3;
  const at = [127, root.length, 127 + root.length, json.length];
  const data = at[2] + json.length;
  [...at, data, 0, data, png.length, 1, 1, 1].forEach((n, i) =>
    head.writeBigUInt64LE(BigInt(n), 8 + i * 8),
  );
  // Clustered, both compressions none, PNG, zooms 0 to 0, the whole world.
  head.set([1, 1, 1, 2, 0, 0], 96);
  [-180, -85, 180, 85].forEach((deg, i) =>
    head.writeInt32LE(deg * 1e7, 102 + i * 4),
  );
  return Buffer.concat([head, root, json, png]);
}

/** 256 px square of one terrarium value. */
function flatPng(value: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const size = 256;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, 2], 8);
  const v = value + 32768;
  const row = Buffer.alloc(1 + size * 3);
  for (let x = 0; x < size; x++) row.set([v >> 8, v & 255, 0], 1 + x * 3);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.concat(Array(size).fill(row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// Every step holds the same rain, and each archive takes longer to arrive than
// Play rests on a step, so a map that ever blanks between steps differs from
// the first picture.
//
// Mutation that turns it red: in Map.tsx, remove Weather's layer and source
// when its url changes and add them again, in place of `setUrl`.
test("Play keeps the last step drawn until the next is in", async ({
  page,
}) => {
  const hour = 3_600_000;
  const start = Math.ceil(Date.now() / hour) * hour;
  const archive = oneTileArchive(flatPng(10));
  const asked = new Set<string>();
  await page.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, (route) =>
    route.abort(),
  );
  await page.route("**/master/**", (route) => route.fulfill({ status: 404 }));
  await page.route("**/master/weather/v1/latest.json", (route) =>
    route.fulfill({
      json: {
        format: 1,
        model: "ecmwf_ifs",
        run: new Date(start - 9 * hour).toISOString(),
        built: new Date(start - hour).toISOString(),
        anchor: new Date(start).toISOString(),
        path: "runs/20261107T0000Z-20261107T0900Z/",
        bounds: [139, -39.5, 156, -26],
        zoom: 5,
        steps: Array.from({ length: 24 }, (_, i) => ({
          time: new Date(start + i * hour).toISOString(),
          hours: 1,
        })),
        totals: [],
        attribution: "",
      },
    }),
  );
  await page.route("**/master/weather/v1/runs/**", async (route) => {
    asked.add(route.request().url());
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const range = /bytes=(\d+)-(\d+)/.exec(
      route.request().headers()["range"] ?? "",
    );
    if (!range) return route.fulfill({ status: 200, body: archive });
    const [from, to] = [Number(range[1]), Number(range[2])];
    return route.fulfill({
      status: 206,
      headers: { "content-range": `bytes ${from}-${to}/${archive.length}` },
      body: archive.subarray(from, to + 1),
    });
  });
  await page.goto("/");
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible({
    timeout: 15_000,
  });
  const { width, height } = page.viewportSize()!;
  const clip = { x: width * 0.6, y: height * 0.6, width: 60, height: 60 };
  const shot = () => page.screenshot({ clip });
  await page.waitForTimeout(1500);
  const bare = await shot();
  await page.getByRole("button", { name: "Layers", exact: true }).click();
  const layers = page.getByRole("dialog", { name: "Map layers" });
  await layers.getByRole("radio", { name: /^Weather/ }).click();
  await layers.getByRole("switch", { name: "Show weather" }).click();
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await shot()).equals(bare)).toBe(false);
  await page.waitForTimeout(500);
  const drawn = await shot();
  // The step after it was read ahead, before Play.
  expect(asked.size).toBe(2);

  await page.getByRole("button", { name: "Play", exact: true }).click();
  let same = 0;
  while (asked.size < 5) {
    expect((await shot()).equals(drawn)).toBe(true);
    same++;
  }
  expect(same).toBeGreaterThan(10);
});
