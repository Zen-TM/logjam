// The compass probe's wiring in MapScreen, read as text: the screen has no
// render test, and the pure helpers' tests (heading.test.ts,
// compassWarnings.test.ts) cannot see this line dropped.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const source = readFileSync(join(__dirname, "MapScreen.tsx"), "utf8");

describe("the compass probe effect", () => {
  const body = source.slice(
    source.lastIndexOf(
      "useEffect(() => {",
      source.indexOf("fieldProbe = magnetometer"),
    ),
    source.indexOf("const handleLocateMe"),
  );

  // Mutation: add a verdict (`compassProbeUrgent`, a warning flag) to the
  // dependency list, and every flip restarts the effect and probes at once, so
  // readings crossing a threshold probe back to back.
  it("restarts only when the sensors do, never on a verdict", () => {
    expect(body.length).toBeGreaterThan(400);
    expect(body).toMatch(/\}, \[sensorsActive, headingWanted\]\);/);
  });

  // Mutation: drop the end-of-probe `setTimeout(probe, …)`, and the cadence
  // no longer follows the verdict (or the chain stops after one probe).
  it("schedules the next probe from the verdict the last one reached", () => {
    expect(body).toMatch(/repeat = setTimeout\(probe, compassProbeDelayMs\(/);
  });
});
