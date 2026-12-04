// When a drag on a notification row counts as "delete". Pure, so the threshold
// is tested rather than felt (swipeDelete.test.ts). A sideways drag claiming
// the touch is `claimsHorizontalDrag` (ui/toastSwipe.ts), shared with the toast.

/** Drag this far across the row (a fraction of its width) and release: gone. */
export const COMMIT_FRACTION = 0.4;
/** A flick at this speed (dp/ms) needs only `FLICK_FRACTION` of the width. */
const FLICK_VELOCITY = 1;
const FLICK_FRACTION = 0.2;

export function swipeDeletes(dx: number, vx: number, width: number): boolean {
  if (width <= 0) return false;
  const far = Math.abs(dx) >= width * COMMIT_FRACTION;
  const flicked =
    Math.abs(vx) >= FLICK_VELOCITY &&
    Math.sign(vx) === Math.sign(dx) &&
    Math.abs(dx) >= width * FLICK_FRACTION;
  return far || flicked;
}
