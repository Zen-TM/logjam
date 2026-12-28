/**
 * The staged ways that stay when `way` is picked. A trip keeps them all. On a
 * place, a new way takes the staged file's spot and never a route's; the same
 * route picked again is not staged twice.
 */
export function keptStagedWays<W extends { routeId?: string }>(
  held: readonly W[],
  way: W,
  manyWays: boolean,
): W[] {
  return held.filter(
    (old) =>
      manyWays || (old.routeId !== undefined && old.routeId !== way.routeId),
  );
}
