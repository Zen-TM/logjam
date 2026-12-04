import { describe, expect, it, vi } from "vitest";
import {
  PAIRED_STAT_LABELS as L,
  lastStatIsAlone,
  pairedStatLayout,
  STAT_PAIRS,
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

describe("lastStatIsAlone", () => {
  const cell = { label: "x", value: "1" };
  const wide = { ...cell, span: true };

  // Mutation: return `stats.length % 2 === 1`, and a full-width stat in the
  // middle (which restarts the row) is miscounted.
  it("is true when the last row holds one stat", () => {
    expect(lastStatIsAlone([cell])).toBe(true);
    expect(lastStatIsAlone([cell, cell, cell])).toBe(true);
    expect(lastStatIsAlone([wide, cell, cell, cell])).toBe(true);
    expect(lastStatIsAlone([cell, cell, wide, cell, cell, cell])).toBe(true);
  });

  it("is false when the last row is full, or is itself the full-width one", () => {
    expect(lastStatIsAlone([])).toBe(false);
    expect(lastStatIsAlone([cell, cell])).toBe(false);
    expect(lastStatIsAlone([cell, wide])).toBe(false);
    expect(lastStatIsAlone([cell, wide, cell, cell])).toBe(false);
  });
});
