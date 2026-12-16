// Both clients' profile charts, read as text: they draw from one shared plot
// (`profilePlot` in @logjam/shared, ADR 0020) so they look alike, and neither
// has a render test that would see one go back to its own maths.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { PROFILE_CHART } from "@logjam/shared";
import { describe, expect, it } from "vitest";

/** Read by `profilePlot` alone, which hands the clients `plotHeight`. */
const PLOT_ONLY: ReadonlySet<keyof typeof PROFILE_CHART> = new Set([
  "axisHeight",
]);
const CLIENT_KEYS = Object.keys(PROFILE_CHART).filter(
  (key) => !PLOT_ONLY.has(key as keyof typeof PROFILE_CHART),
);

const clients = [
  { name: "Logjam Web", file: join(__dirname, "ProfileChart.tsx") },
  {
    name: "Logjam GPS",
    file: join(__dirname, "../../../mobile/src/ui/ProfileChart.tsx"),
  },
].map(({ name, file }) => ({
  name,
  // Code only: a comment naming PROFILE_CHART.height is no use of it.
  // `[^:]` keeps a URL's `//`.
  source: readFileSync(file, "utf8").replace(
    /\/\*[\s\S]*?\*\/|(^|[^:])\/\/.*/gm,
    "$1",
  ),
}));

describe("the profile chart on both clients", () => {
  // Mutation: place the points, build the line or fill, or find the scrubbed
  // point with a client's own code, or hard-code a size, stroke or opacity
  // PROFILE_CHART holds, and that client's file stops naming it.
  it.each(clients)("$name draws from the shared plot", ({ source }) => {
    expect(source).toMatch(/\bprofilePlot\(/);
    expect(source).toMatch(/\bnearestPlotPoint\(/);
    expect(CLIENT_KEYS.length).toBeGreaterThanOrEqual(4);
    for (const key of CLIENT_KEYS) {
      expect(source).toContain(`PROFILE_CHART.${key}`);
    }
  });
});
