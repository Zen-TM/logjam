import { describe, expect, it, vi } from "vitest";
import {
  PAIRED_STAT_LABELS as L,
  pairedStatLayout,
  STAT_PAIRS,
  wideStats,
} from "./statPairs.js";

const stat = (
  label: string,
): { label: string; value: string; span?: boolean } => ({
  label,
  value: "1",
});

describe("pairedStatLayout", () => {
  // Red when a pair is split (its second lands elsewhere) or a lone stat is
  // left to share a row with a stranger.
  it("keeps a pair on one row and gives a lone stat the whole row", () => {
    const out = pairedStatLayout([
      stat("Distance"),
      stat(L.ascent),
      stat(L.descent),
      stat(L.highPoint),
      stat("Size"),
      stat(L.lowPoint),
    ]);
    expect(out.map((s) => [s.label, Boolean(s.span)])).toEqual([
      ["Distance", true],
      [L.ascent, false],
      [L.descent, false],
      [L.highPoint, false],
      [L.lowPoint, false],
      ["Size", true],
    ]);
  });

  // Red when the pair leaves STAT_PAIRS: a track's Time and Distance then
  // take a row each again.
  it("puts a track's time and distance on one row", () => {
    const out = pairedStatLayout([stat(L.time), stat(L.distance)]);
    expect(out.map((s) => [s.label, Boolean(s.span)])).toEqual([
      [L.time, false],
      [L.distance, false],
    ]);
    expect(pairedStatLayout([stat(L.distance)])[0].span).toBe(true);
  });

  it("spans a stat whose partner is not on the grid", () => {
    expect(pairedStatLayout([stat(L.ascent)])[0].span).toBe(true);
  });

  it("never names a label in two pairs", () => {
    const labels = STAT_PAIRS.flat();
    expect(new Set(labels).size).toBe(labels.length);
  });
});

describe("isLiveReadStat", () => {
  // Mutation: compare with the English "Time" and "Distance" instead of
  // `PAIRED_STAT_LABELS`: the pseudo-language's labels stop matching.
  it("finds the time and distance rows in a language other than English", async () => {
    (globalThis as { LOGJAM_LANGUAGE?: string }).LOGJAM_LANGUAGE = "en-XA";
    vi.resetModules();
    try {
      const mod = await import("./statPairs.js");
      expect(mod.PAIRED_STAT_LABELS.time).not.toBe("Time");
      expect(mod.isLiveReadStat(mod.PAIRED_STAT_LABELS.time)).toBe(true);
      expect(mod.isLiveReadStat(mod.PAIRED_STAT_LABELS.distance)).toBe(true);
      expect(mod.isLiveReadStat(mod.PAIRED_STAT_LABELS.ascent)).toBe(false);
    } finally {
      delete (globalThis as { LOGJAM_LANGUAGE?: string }).LOGJAM_LANGUAGE;
      vi.resetModules();
    }
  });
});

describe("wideStats", () => {
  const cell = { label: "x", value: "1" };
  const wide = { ...cell, span: true };

  // Mutations: count every stat, not those since the last full-width one; or
  // widen only the grid's last stat.
  it.each([
    [[], []],
    [[cell], [true]],
    [
      [cell, cell],
      [false, false],
    ],
    [
      [cell, cell, cell],
      [false, false, true],
    ],
    [
      [wide, cell, cell, cell],
      [true, false, false, true],
    ],
    [
      [cell, wide, cell, cell],
      [true, true, false, false],
    ],
    [
      [cell, cell, wide, cell, cell, cell],
      [false, false, true, false, false, true],
    ],
  ])("gives a stat alone in its row the whole row: %#", (stats, expected) => {
    expect(wideStats(stats)).toEqual(expected);
  });
});
