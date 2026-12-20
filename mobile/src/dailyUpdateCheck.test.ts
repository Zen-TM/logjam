import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { checkForUpdateOnce, updateCheckDue } from "./dailyUpdateCheck";

const updates = vi.hoisted(() => ({
  isEnabled: true,
  checkForUpdateAsync: vi.fn(),
  fetchUpdateAsync: vi.fn(),
  reloadAsync: vi.fn(),
}));
const prefs = vi.hoisted(() => ({
  read: vi.fn<(k: string) => string | null>(),
  write: vi.fn(),
}));
vi.mock("expo-updates", () => updates);
vi.mock("./prefsDb", () => ({
  readPref: prefs.read,
  writePref: prefs.write,
}));

const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 21, 12);

describe("the daily update check", () => {
  // Mutation: compare with `>` instead of `>=` against 24 h, or treat a
  // missing or future stored time as "not due": a phone then checks a day
  // late, or never (a clock set back, an unreadable value).
  it("is due from 24 hours after the last completed check", () => {
    expect(updateCheckDue(null, NOW)).toBe(true);
    expect(updateCheckDue("garbage", NOW)).toBe(true);
    expect(updateCheckDue(String(NOW - 24 * HOUR + 1), NOW)).toBe(false);
    expect(updateCheckDue(String(NOW - 24 * HOUR), NOW)).toBe(true);
    expect(updateCheckDue(String(NOW + HOUR), NOW)).toBe(true);
  });

  describe("once after launch", () => {
    beforeEach(() => {
      vi.stubGlobal("__DEV__", false);
      updates.isEnabled = true;
      prefs.read.mockReturnValue(null);
      updates.checkForUpdateAsync.mockResolvedValue({ isAvailable: true });
      updates.fetchUpdateAsync.mockResolvedValue({});
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.clearAllMocks();
    });

    // Mutation: call reloadAsync after the fetch (an update applying under
    // the user's hands), or record the check before the fetch has finished
    // (a failed download is then not retried for a day).
    it("fetches without reloading and records the time only once it is done", async () => {
      await checkForUpdateOnce(NOW);
      expect(updates.fetchUpdateAsync).toHaveBeenCalledOnce();
      expect(updates.reloadAsync).not.toHaveBeenCalled();
      expect(prefs.write).toHaveBeenCalledWith(
        "updates.lastCheck",
        String(NOW),
      );

      prefs.write.mockClear();
      updates.fetchUpdateAsync.mockRejectedValueOnce(new Error("offline"));
      await expect(checkForUpdateOnce(NOW)).resolves.toBeUndefined();
      expect(prefs.write).not.toHaveBeenCalled();
    });

    // Mutation: drop the `__DEV__`/`isEnabled` guard: a dev client or a build
    // without expo-updates calls an API that throws or reaches the server.
    it("does nothing when updates are off, in development, or not due", async () => {
      updates.isEnabled = false;
      await checkForUpdateOnce(NOW);
      updates.isEnabled = true;
      vi.stubGlobal("__DEV__", true);
      await checkForUpdateOnce(NOW);
      vi.stubGlobal("__DEV__", false);
      prefs.read.mockReturnValue(String(NOW - HOUR));
      await checkForUpdateOnce(NOW);
      expect(updates.checkForUpdateAsync).not.toHaveBeenCalled();
    });
  });
});
