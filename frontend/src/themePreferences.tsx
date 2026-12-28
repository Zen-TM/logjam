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
  normalizeUserUiPreferences,
  schemeForOs,
  storedThemeSchemeId,
  THEME_SCHEMES,
  THEME_SCHEME_ORDER,
  type ThemeScheme,
  type ThemeSchemeId,
  t,
} from "@logjam/shared";
import { fetchCurrentUser, updateCurrentUserThemeScheme } from "./placeUtils";
import { messageFromError } from "./errors/messageFromError";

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

/** Until the account holds a pick, the scheme follows the OS. */
const osScheme = () =>
  schemeForOs(
    window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? true,
  );

type ThemePreferencesContextValue = {
  schemeId: ThemeSchemeId;
  schemes: ThemeScheme[];
  isHydrating: boolean;
  isSaving: boolean;
  error: string | null;
  setThemeScheme: (id: ThemeSchemeId) => Promise<void>;
  hydrateFromUser: () => Promise<void>;
};

const ThemePreferencesContext =
  createContext<ThemePreferencesContextValue | null>(null);

export function ThemePreferencesProvider({
  children,
}: {
  children: ReactNode;
}) {
  const [schemeId, setSchemeId] = useState<ThemeSchemeId>(osScheme);
  const [isHydrating, setIsHydrating] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    applyScheme(schemeId);
  }, [schemeId]);

  const hydrateFromUser = useCallback(async () => {
    setIsHydrating(true);
    setError(null);

    try {
      const user = await fetchCurrentUser();
      setSchemeId(storedThemeSchemeId(user.uiPreferences) ?? osScheme());
    } catch (err) {
      // Best-effort: keep the local default theme rather than surface a
      // toast for a background hydration failure — but still log it, or a
      // systematic failure (e.g. a 500 on /users/me) is invisible.
      console.error(err);
    } finally {
      setIsHydrating(false);
    }
  }, []);

  const setThemeScheme = useCallback(
    async (nextId: ThemeSchemeId) => {
      if (nextId === schemeId) return;

      const previous = schemeId;
      setSchemeId(nextId);
      setIsSaving(true);
      setError(null);

      try {
        const updated = await updateCurrentUserThemeScheme(nextId);
        const normalized = normalizeUserUiPreferences(updated.uiPreferences);
        setSchemeId(normalized.themeSchemeId);
      } catch (err) {
        console.error(err);
        setSchemeId(previous);
        setError(messageFromError(err, t`Couldn't save theme. Try again.`));
      } finally {
        setIsSaving(false);
      }
    },
    [schemeId],
  );

  const value = useMemo<ThemePreferencesContextValue>(
    () => ({
      schemeId,
      schemes: THEME_SCHEME_ORDER.map((id: ThemeSchemeId) => THEME_SCHEMES[id]),
      isHydrating,
      isSaving,
      error,
      setThemeScheme,
      hydrateFromUser,
    }),
    [schemeId, isHydrating, isSaving, error, setThemeScheme, hydrateFromUser],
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
