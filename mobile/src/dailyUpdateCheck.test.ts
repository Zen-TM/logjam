import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CHECK_DELAY_MS,
  checkForUpdateOnce,
  scheduleUpdateCheck,
  updateCheckDue,
} from "./dailyUpdateCheck";

const updates = vi.hoisted(() => ({
  isEnabled: true,
  channel: "production" as string | null,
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
      updates.channel = "production";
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

    // Mutation: fetch only when `isAvailable` (drop `|| isRollBackToEmbedded`):
    // a rollBackToEmbedded directive answers isAvailable false, so the phone
    // never takes it and `ota-rollback.yml -f to=embedded` reaches no one.
    it("fetches a rollBackToEmbedded directive, and nothing when there is none", async () => {
      updates.checkForUpdateAsync.mockResolvedValue({
        isAvailable: false,
        isRollBackToEmbedded: true,
      });
      await checkForUpdateOnce(NOW);
      expect(updates.fetchUpdateAsync).toHaveBeenCalledOnce();

      updates.fetchUpdateAsync.mockClear();
      updates.checkForUpdateAsync.mockResolvedValue({
        isAvailable: false,
        isRollBackToEmbedded: false,
      });
      await checkForUpdateOnce(NOW);
      expect(updates.fetchUpdateAsync).not.toHaveBeenCalled();
    });

    // Mutation: drop the `!Updates.channel` guard: a build with no channel
    // (build-local-apk.sh) asks the endpoint on every launch and gets a 400.
    it("skips a build that has no update channel", async () => {
      updates.channel = null;
      await checkForUpdateOnce(NOW);
      updates.channel = "";
      await checkForUpdateOnce(NOW);
      expect(updates.checkForUpdateAsync).not.toHaveBeenCalled();
    });

    // Mutation: start the check at mount (a delay of 0): it then competes with
    // the first sync after sign-in.
    it("starts a minute after mount, and not at all once unmounted", () => {
      vi.useFakeTimers();
      try {
        const cancel = scheduleUpdateCheck();
        vi.advanceTimersByTime(CHECK_DELAY_MS - 1);
        expect(updates.checkForUpdateAsync).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(updates.checkForUpdateAsync).toHaveBeenCalledOnce();

        updates.checkForUpdateAsync.mockClear();
        scheduleUpdateCheck()();
        vi.advanceTimersByTime(CHECK_DELAY_MS * 2);
        expect(updates.checkForUpdateAsync).not.toHaveBeenCalled();
        cancel();
      } finally {
        vi.useRealTimers();
      }
    });

    // Mutation: call checkForUpdateOnce from App.tsx's mount effect, or drop
    // the scheduleUpdateCheck effect: the check then runs at mount, or never.
    it("is scheduled once from App.tsx, never called there directly", () => {
      const app = readFileSync(join(__dirname, "../App.tsx"), "utf8");
      expect(
        app.match(/useEffect\(\(\) => scheduleUpdateCheck\(\), \[\]\)/g),
      ).toHaveLength(1);
      expect(app).not.toMatch(/checkForUpdateOnce\(/);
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
