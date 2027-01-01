import { useCallback, useState, useSyncExternalStore } from "react";

/** Shared narrow-web breakpoint. Keep in sync with the `max-width: 768px`
 *  media queries in the CSS Modules (NavRail, SidebarPanel, Map, index.css). */
export const MOBILE_MAX_WIDTH_PX = 768;

/** A phone held sideways, where `PortraitNotice` stands in for the page. The
 *  window's height tells it from a tablet: at 500 px or less the map buttons
 *  and the nav rail run out of room, so a very small tablet may count too. The
 *  width floor keeps out an upright phone whose keyboard has shrunk the window
 *  to wider than tall. */
export const PHONE_LANDSCAPE =
  "(orientation: landscape) and (max-height: 500px) and (min-width: 500px) and (pointer: coarse)";

/** Whether a CSS media query matches, live. The browser's own `matchMedia`,
 *  subscribed through React so a resize or a pointer change re-renders. */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
  );
}

/** True on phone-sized viewports. Drives JS-only narrow behaviour that CSS
 *  can't express: a page that fills the phone instead of the side panel, the
 *  drawing tools' BottomSheet, `fullScreen` dialogs, and hiding the page
 *  during map-pick modes.
 *
 *  While printing it keeps the screen's answer: paper is laid out wider than
 *  a phone (A4 is about 794 px), and flipping would remount the side panel
 *  mid-print, and a plan's print summary with it. A phone turned sideways keeps
 *  it too: it is wider than 768 px, and the flip would drop what the hidden page
 *  holds. Guard: useIsMobile.test.ts. */
export function useIsMobile(): boolean {
  const narrow = useMediaQuery(`(max-width: ${MOBILE_MAX_WIDTH_PX}px)`);
  const holding = useMediaQuery(`print, ${PHONE_LANDSCAPE}`);
  const [held, setHeld] = useState(narrow);
  if (!holding && held !== narrow) setHeld(narrow);
  return holding ? held : narrow;
}
