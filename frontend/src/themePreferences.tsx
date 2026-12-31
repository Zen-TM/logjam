import {
  createContext,
  useCallback,
  useEffect,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  DEFAULT_THEME_SCHEME_ID,
  normalizeThemeSchemeId,
  schemeForOs,
  THEME_SCHEMES,
  THEME_SCHEME_ORDER,
  type ThemeScheme,
  type ThemeSchemeId,
} from "@logjam/shared";

/** Every scheme's colours are in tokens.generated.css under
 *  `[data-scheme="<id>"]`; choosing one is setting the attribute. The map
 *  listens for the event to repaint what it reads from those colours. The
 *  `theme-color` tag tints the bar above the page, installed or in a tab. */
function applyScheme(id: ThemeSchemeId) {
  document.documentElement.dataset.scheme = id;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", THEME_SCHEMES[id].tokens.page);
  window.dispatchEvent(new Event("logjam-theme-change"));
}

const THEME_KEY = "logjam.theme";

/** This browser's pick, or the OS's scheme while it holds none. */
function initialScheme(): ThemeSchemeId {
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(THEME_KEY);
  } catch {
    // Storage blocked: no pick to read.
  }
  return (
    normalizeThemeSchemeId(stored) ??
    schemeForOs(
      window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? true,
    )
  );
}

type ThemePreferencesContextValue = {
  schemeId: ThemeSchemeId;
  schemes: ThemeScheme[];
  setThemeScheme: (id: ThemeSchemeId) => void;
};

const ThemePreferencesContext =
  createContext<ThemePreferencesContextValue | null>(null);

export function ThemePreferencesProvider({
  children,
}: {
  children: ReactNode;
}) {
  const [schemeId, setSchemeId] = useState<ThemeSchemeId>(initialScheme);

  useEffect(() => {
    applyScheme(schemeId);
  }, [schemeId]);

  // Stored only on a pick, never on mount: `useStoredState` would write the
  // OS's scheme as if it were one, and the browser would stop following the OS.
  const setThemeScheme = useCallback((id: ThemeSchemeId) => {
    setSchemeId(id);
    try {
      localStorage.setItem(THEME_KEY, id);
    } catch (err) {
      console.warn("Couldn't store the theme", err);
    }
  }, []);

  const value = useMemo<ThemePreferencesContextValue>(
    () => ({
      schemeId,
      schemes: THEME_SCHEME_ORDER.map((id: ThemeSchemeId) => THEME_SCHEMES[id]),
      setThemeScheme,
    }),
    [schemeId, setThemeScheme],
  );

  return (
    <ThemePreferencesContext.Provider value={value}>
      {children}
    </ThemePreferencesContext.Provider>
  );
}

export function useThemePreferences() {
  const context = useContext(ThemePreferencesContext);
  if (!context) {
    throw new Error(
      "useThemePreferences must be used inside ThemePreferencesProvider",
    );
  }
  return context;
}

/**
 * The active scheme's tokens, for a leaf that computes from them (`Chip`).
 * Unlike `useThemePreferences` it works outside the provider, where the scheme
 * is the default one, so a component under test needs no wrapper.
 */
export function useSchemeTokens() {
  const context = useContext(ThemePreferencesContext);
  return THEME_SCHEMES[context?.schemeId ?? DEFAULT_THEME_SCHEME_ID].tokens;
}
