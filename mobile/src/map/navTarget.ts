/** A tapped point's target id starts with this; any other is a place's. */
export const MAP_POINT_ID = "map-point-";

/**
 * What is being navigated to, or null once it is a place this account no
 * longer has (deleted, or its share ended): its name and position must not
 * stay on the map. `places` is undefined until the mirror has been read.
 */
export function liveNavTarget<T extends { id: string }>(
  target: T | null,
  places: readonly { id: string }[] | null | undefined,
): T | null {
  if (!target || !places || target.id.startsWith(MAP_POINT_ID)) return target;
  return places.some((place) => place.id === target.id) ? target : null;
}
