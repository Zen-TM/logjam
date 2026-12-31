import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

// The theme is this phone's own: Ghost Gum until someone picks one here, then
// the pick. theme.ts reads it at module evaluation, so each test loads its own
// copy.
const prefs = vi.hoisted(() => new Map<string, string>());
vi.mock("./prefsDb", () => ({
  readPref: (key: string) => prefs.get(key) ?? null,
  writePref: (key: string, value: string) => {
    prefs.set(key, value);
    return true;
  },
}));
// Read outside a render: a context with no provider holds its default, which is
// the scheme theme.ts resolved as it loaded.
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useContext: (context: { _currentValue: unknown }) => context._currentValue,
}));

async function launch() {
  vi.resetModules();
  const theme = await import("./theme");
  return { theme, id: theme.useThemeSchemeId() };
}

afterEach(() => prefs.clear());

describe("the scheme Logjam GPS opens in", () => {
  // Mutation: resolve the default with `schemeForOs(true)` in theme.ts.
  it("is Ghost Gum before a pick", async () => {
    expect((await launch()).id).toBe("ghostGum");
  });

  // Mutation: drop the `writePref` or the `readPref` in theme.ts.
  it("is the pick made on this phone", async () => {
    const { theme } = await launch();
    theme.setThemeSchemeId("basalt");
    expect((await launch()).id).toBe("basalt");
  });
});

// Mutation: put back the PATCH in DisplaySettingsScreen's `chooseScheme`, or
// the effect in AppShell that repainted the phone in the account's scheme.
it("neither sends a pick to the account nor takes one from it", () => {
  // The second entry is the floor: what shows the file is still the one where
  // a pick is made, or where the account's preferences are read.
  for (const [file, holds] of [
    ["screens/settings/DisplaySettingsScreen.tsx", "setThemeSchemeId(id)"],
    ["AppShell.tsx", "userQuery.data?.uiPreferences"],
  ]) {
    const source = readFileSync(join(__dirname, file), "utf8");
    expect(source).toContain(holds);
    expect(source).not.toMatch(/themeSchemeId\b/);
  }
});
