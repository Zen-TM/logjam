import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();
vi.mock("../prefsDb", () => ({
  readPref: (key: string) => store.get(key) ?? null,
  writePref: (key: string, value: string) => {
    store.set(key, value);
    return true;
  },
}));
const permission = { status: "undetermined" };
const request = vi.fn(async () => ({ status: "denied" }));
vi.mock("expo-location", () => ({
  getForegroundPermissionsAsync: async () => permission,
  requestForegroundPermissionsAsync: () => request(),
}));
vi.mock("../permissionAlert", () => ({ alertPermissionDenied: vi.fn() }));

const { isCompassEnabled, setCompassEnabled } = await import(
  "./compassPreference"
);
const { isSpeedElevationEnabled, writeSpeedElevationEnabled } = await import(
  "./mapPreferences"
);
const { askForLocationOnOpen } = await import("./locationPermission");
const { releaseCrashReportWaiters, setCrashReportsEnabled } = await import(
  "../sentry/crashReportPreference"
);

beforeEach(() => {
  store.clear();
  setCrashReportsEnabled(false);
  request.mockClear();
  permission.status = "undetermined";
});

describe("map instruments", () => {
  // Mutation: read either preference as `=== "on"`.
  it("are on until switched off", () => {
    expect([isCompassEnabled(), isSpeedElevationEnabled()]).toEqual([
      true,
      true,
    ]);
    setCompassEnabled(false);
    writeSpeedElevationEnabled(false);
    expect([isCompassEnabled(), isSpeedElevationEnabled()]).toEqual([
      false,
      false,
    ]);
  });
});

describe("askForLocationOnOpen", () => {
  // Mutation: drop the `ASKED_KEY` early return.
  it("asks once, and stays quiet after a refusal", async () => {
    expect(await askForLocationOnOpen()).toBe(false);
    expect(await askForLocationOnOpen()).toBe(false);
    expect(request).toHaveBeenCalledTimes(1);
  });

  // Mutation: drop the `await crashReportChoiceMade()`, or resolve the waiters
  // in `setCrashReportsEnabled`.
  it("waits for the crash report sheet to close", async () => {
    store.clear();
    const asked = askForLocationOnOpen();
    await new Promise((resolve) => setTimeout(resolve));
    expect(request).not.toHaveBeenCalled();
    setCrashReportsEnabled(false);
    await new Promise((resolve) => setTimeout(resolve));
    expect(request).not.toHaveBeenCalled();
    releaseCrashReportWaiters();
    await asked;
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("does not ask when already allowed", async () => {
    permission.status = "granted";
    expect(await askForLocationOnOpen()).toBe(true);
    expect(request).not.toHaveBeenCalled();
  });
});
