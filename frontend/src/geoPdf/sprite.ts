// The NSW style's icons and fill patterns, cut from our own vendored sprite.
import { NSW_STYLE } from "@logjam/shared";
import type { Sprite, SpriteImage } from "./draw/basemap";
import type { TileFetcher } from "./tiles";

type Entry = {
  x: number;
  y: number;
  width: number;
  height: number;
  pixelRatio: number;
};

/** The images the style's layers name. Throws where the sprite will not load:
 *  a sheet without its cliff stipple is not the map. */
export async function loadNswSprite(
  fetcher: TileFetcher,
  origin: string,
): Promise<Sprite> {
  const base = `${origin}/${NSW_STYLE.assets}/sprite@2x`;
  const [json, png] = await Promise.all([
    fetcher.http(`${base}.json`, -2),
    fetcher.http(`${base}.png`, -2),
  ]);
  if (!json || !png) throw new Error("sprite did not load");
  const entries = JSON.parse(new TextDecoder().decode(json)) as Record<
    string,
    Entry
  >;
  const sheet = await createImageBitmap(new Blob([png]));
  const prefix = `${NSW_STYLE.spriteId}:`;
  const names = new Set(
    NSW_STYLE.layers.flatMap((l) =>
      [l.layout?.["icon-image"], l.paint?.["fill-pattern"]].filter(
        (v): v is string => typeof v === "string",
      ),
    ),
  );
  const out = new Map<string, SpriteImage>();
  await Promise.all(
    [...names].map(async (name) => {
      const e = entries[name.slice(prefix.length)];
      if (!e) throw new Error("sprite is missing an image");
      out.set(name, {
        image: await createImageBitmap(sheet, e.x, e.y, e.width, e.height),
        ratio: e.pixelRatio,
      });
    }),
  );
  return out;
}
