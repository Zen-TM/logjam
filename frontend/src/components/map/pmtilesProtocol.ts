import { PMTiles, Protocol } from "pmtiles";

/** Every `pmtiles://` source the map draws is read through this one. */
export const pmtilesProtocol = new Protocol();

const held = new Set<string>();

/**
 * Reads a small archive whole into memory, so the map then draws it with no
 * request. Rejects when it can't be had; the map's own read, and its error
 * handling, are unchanged by that.
 */
// ponytail: held for the page's life. A weather run is about 12 MB in all;
// drop a replaced run's archives if a tab left playing for days matters.
export async function holdArchive(
  url: string,
  signal: AbortSignal,
): Promise<void> {
  if (held.has(url)) return;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error();
  const bytes = await res.arrayBuffer();
  pmtilesProtocol.add(
    new PMTiles({
      getKey: () => url,
      getBytes: async (offset, length) => ({
        data: bytes.slice(offset, offset + length),
      }),
    }),
  );
  held.add(url);
}
