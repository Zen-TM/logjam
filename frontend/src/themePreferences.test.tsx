import { THEME_SCHEMES } from "@logjam/shared";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  ThemePreferencesProvider,
  useThemePreferences,
} from "./themePreferences";

const wrapper = ({ children }: { children: ReactNode }) => (
  <ThemePreferencesProvider>{children}</ThemePreferencesProvider>
);

function osIs(mode: "light" | "dark") {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("dark") === (mode === "dark"),
  }));
}

const open = () => renderHook(() => useThemePreferences(), { wrapper }).result;

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

// Mutation: replace `schemeForOs(...)` in `initialScheme` with a constant, or
// store the scheme on mount (the last assertion).
it.each([
  ["light", "ghostGum"],
  ["dark", "sandstone"],
] as const)("follows a %s OS until this browser holds a pick", (os, scheme) => {
  osIs(os);
  expect(open().current.schemeId).toBe(scheme);
  expect(localStorage.length).toBe(0);
});

// Mutation: drop the `setItem` in `setThemeScheme`, or the `getItem` in
// `initialScheme`.
it("keeps a pick in this browser, whatever the OS says", () => {
  osIs("light");
  const first = open();
  act(() => first.current.setThemeScheme("basalt"));
  expect(first.current.schemeId).toBe("basalt");
  cleanup();
  expect(open().current.schemeId).toBe("basalt");
});

// Mutation: drop the `theme-color` lines from `applyScheme`.
it("tints the bar above the page to the scheme in use", () => {
  const tag = document.createElement("meta");
  tag.name = "theme-color";
  document.head.append(tag);
  osIs("light");
  const theme = open();
  act(() => theme.current.setThemeScheme("basalt"));
  expect(tag.content).toBe(THEME_SCHEMES.basalt.tokens.page);
  tag.remove();
});
