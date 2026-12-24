import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = new URL("..", import.meta.url).pathname;

describe("holdTick", () => {
  // A press-and-hold that commits ticks once (mobile/DESIGN.md §3). `Row` ticks
  // for its callers, so only a bare `Pressable` can forget.
  // Red when one does: delete `holdTick();` in media/MediaStrip.tsx.
  it("every Pressable with a hold ticks", () => {
    const holds = readdirSync(SRC, { recursive: true, encoding: "utf8" })
      .filter((name) => name.endsWith(".tsx"))
      .flatMap((name) =>
        readFileSync(join(SRC, name), "utf8")
          .split(/<Pressable\b/)
          .slice(1)
          .flatMap((element) => {
            const handler = element.match(
              /^(?:(?!<[A-Z/])[\s\S])*?\bonLongPress=\{([\s\S]*?)\n\s*\}\n/,
            );
            return handler
              ? [{ name, ticks: /holdTick\(\)/.test(handler[1]) }]
              : [];
          }),
      );
    expect(holds.length).toBeGreaterThanOrEqual(3);
    expect(holds.filter((hold) => !hold.ticks)).toEqual([]);
  });
});
