/** Steps free either way before the viewer meets a real end. */
const RUNWAY = 100;

/**
 * The pages of a set that wraps: the set laid end to end, opened in the middle
 * copy, so a swipe past the last item meets the first with no jump. Page `p`
 * shows item `p % count`.
 *
 * ponytail: it does end, `RUNWAY` steps or more from where it opened.
 */
export function wrapPages(
  count: number,
  startIndex: number,
): { pageCount: number; startPage: number } {
  if (count < 2) return { pageCount: count, startPage: 0 };
  const copiesEachSide = Math.ceil(RUNWAY / count);
  return {
    pageCount: (copiesEachSide * 2 + 1) * count,
    startPage: copiesEachSide * count + startIndex,
  };
}
