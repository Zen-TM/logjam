// What both clients do when a basemap's tile server is unreachable. Whether
// the phone or browser itself is offline is a different question and is the
// client's to answer first: an offline device marks nothing down.

import { BASEMAP_CATALOG } from "./geoPdfBaseLayers.js";
import { t } from "./i18n.js";
import { NSW_STYLE } from "./nswStyle.js";
export const BASEMAP_UNAVAILABLE_LABEL = t`Not available right now`;

/** Consecutive failed tile loads of the active basemap before it counts as down. */
export const BASEMAP_FAIL_AFTER = 3;

/** Whether a failed tile request says the server is down. A 404 is a tile the
 *  provider simply doesn't have (outside its coverage), not an outage; other
 *  4xx are a refusal, which a reachable server gives. */
export function isServerFault(status: number | null | undefined): boolean {
  return status == null || status === 0 || status >= 500;
}

const PROBE_TIMEOUT_MS = 6_000;

/** What one request says of a server: any answer short of a server fault, a
 *  fault, or nothing at all, which may be the connection's doing. HEAD, so no
 *  image is downloaded; a server that refuses HEAD still answers. */
async function ask(url: string): Promise<"answer" | "fault" | "silence"> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), PROBE_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: "HEAD",
      signal: abort.signal,
    });
    return isServerFault(response.status) ? "fault" : "answer";
  } catch {
    return "silence";
  } finally {
    clearTimeout(timer);
  }
}

/** True when the server gave any answer short of a server fault. */
export async function serverAnswers(url: string): Promise<boolean> {
  return (await ask(url)) === "answer";
}

/** Whether the server at `url` is up or down, or null where the connection is
 *  too weak to say: the caller keeps what it knew. A server fault is its own
 *  word for it. Silence is an outage only when `referenceUrl`, a server of
 *  ours, answers after it and the server is silent again. `wanted` is asked
 *  before each further request, so a check nobody waits for stops. */
export async function serverVerdict(
  url: string,
  referenceUrl: string,
  wanted: () => boolean = () => true,
): Promise<"up" | "down" | null> {
  const first = await ask(url);
  if (first !== "silence") return first === "answer" ? "up" : "down";
  if (!wanted() || (await ask(referenceUrl)) === "silence") return null;
  if (!wanted()) return null;
  return (await ask(url)) === "answer" ? "up" : "down";
}

// The Katoomba tile the bundled swatches are cut from.
const PROBE_TILE = { z: 13, x: 7516, y: 4911 };

/** The one tile `serverAnswers` is asked for, of a basemap on someone else's
 *  server. Our own drawn map has none. */
export function basemapProbeUrl(id: string): string {
  const entry = BASEMAP_CATALOG.find((e) => e.id === id);
  const template =
    entry?.kind === "raster"
      ? entry.urlTemplate
      : entry?.kind === "hosted-vector"
        ? NSW_STYLE.sources[NSW_STYLE.sourceId]!.tiles[0]
        : undefined;
  if (template === undefined) throw new Error(`No tile server for: ${id}`);
  return template
    .replace("{z}", String(PROBE_TILE.z))
    .replace("{x}", String(PROBE_TILE.x))
    .replace("{y}", String(PROBE_TILE.y));
}

/** `down` with `id` set or cleared; the same set back when nothing changes, so
 *  a state setter given it does not re-render. */
export function withBasemapDown(
  down: ReadonlySet<string>,
  id: string,
  isDown: boolean,
): ReadonlySet<string> {
  if (down.has(id) === isDown) return down;
  const next = new Set(down);
  if (isDown) next.add(id);
  else next.delete(id);
  return next;
}

/** The basemap to draw: the user's pick, or `fallback` while the pick is down.
 *  The pick itself is never changed, so it returns when the server does. */
export function basemapToShow(
  picked: string,
  down: ReadonlySet<string>,
  fallback: string,
): string {
  return down.has(picked) && picked !== fallback && !down.has(fallback)
    ? fallback
    : picked;
}

export function basemapFallbackNotice(name: string, fallbackName: string) {
  return t`${name} isn't available right now. Showing ${fallbackName} instead.`;
}
