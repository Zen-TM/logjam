// A tap on a place's or a trip's route opens the map with that route layer on.
// Read as text: neither screen has a render test.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, it } from "vitest";

const read = (file: string) => readFileSync(join(__dirname, file), "utf8");

// Mutation: drop `placeRoutes: true` from one stack's onFocusOnMap, or the
// `setShowPlaceRoutes` that reads it, and the map lands on an empty patch.
it("turns the Place routes layer on from every stack's place page", () => {
  const pages = read("../AppShell.tsx")
    .split("<PlaceDetailScreen")
    .slice(1)
    .map((page) => page.slice(0, page.indexOf("/>")));
  expect(pages.length).toBeGreaterThanOrEqual(4);
  for (const page of pages) expect(page).toMatch(/placeRoutes: true/);
  expect(read("MapScreen.tsx")).toMatch(
    /if \(focus\.placeRoutes\) setShowPlaceRoutes\(true\);/,
  );
});

// Mutation: drop `tripRoutes: true` from one stack's trip page, or the
// `setShowTripRoutes` that reads it.
it("turns the Trip routes layer on from every stack's trip page", () => {
  const pages = read("../AppShell.tsx")
    .split("<TripDetailScreen")
    .slice(1)
    .map((page) => page.slice(0, page.indexOf("/>")));
  expect(pages.length).toBeGreaterThanOrEqual(4);
  for (const page of pages) expect(page).toMatch(/tripRoutes: true/);
  expect(read("MapScreen.tsx")).toMatch(
    /if \(focus\.tripRoutes\) setShowTripRoutes\(true\);/,
  );
});
