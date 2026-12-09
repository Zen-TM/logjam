/** How far above a docked panel's top a point's centre is left: clear of the
 *  dot's own radius with room to see it. */
export const KEEP_CLEAR_MARGIN_PX = 28;

/** How far to move the map up so a point at `pointY` sits a margin above a
 *  panel or sheet whose top is at `panelTop`, below the map's top at `mapTop`
 *  (all one coordinate space, in logical pixels); 0 when it already does, so a
 *  point in view never moves the map. On a short screen the margin shrinks to
 *  half the strip above the panel, and a panel that fills it asks for nothing.
 *  Logjam Web's docked panels and Logjam GPS's bottom sheets both ask this,
 *  so a tapped point is never left behind what describes it. Guards:
 *  `keepPointClear.test.ts` here for the rule; `useKeepPointClear.test.tsx`
 *  (web) and `mobile/src/map/keepPointClear.test.ts` (GPS) that each asks it. */
export function liftToClearPanel(
  pointY: number,
  panelTop: number,
  mapTop = 0,
): number {
  const room = panelTop - mapTop;
  if (room <= 0) return 0;
  return Math.max(
    0,
    pointY - (panelTop - Math.min(KEEP_CLEAR_MARGIN_PX, room / 2)),
  );
}
