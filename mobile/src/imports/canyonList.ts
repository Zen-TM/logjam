// A region's RopeWiki canyon list, read as the GeoJSON file it arrives as, for
// a guest: signed in, Logjam Web imports it and sync brings it here.
//
// PRIVACY: a public route. The request says which region and nothing else: no
// session, no position. Guard: canyonList.test.ts ("sends the region and
// nothing else").
import { importContents, parseVectorImport, type Region } from "@logjam/shared";

import { config } from "../config";
import type { ImportPreview } from "./vectorImports";

const TIMEOUT_MS = 30_000;

/** Throws when the list can't be fetched or read. */
export async function fetchCanyonList(region: Region): Promise<ImportPreview> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(
      `${config.apiUrl}/ropewiki/canyons?region=${region.id}`,
      { signal: controller.signal },
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const text = await response.text();
    const parsed = parseVectorImport("ropewiki.geojson", text);
    return {
      text,
      format: "geojson",
      parsed,
      contents: importContents(parsed),
      baseName: "RopeWiki",
      sentBy: null,
    };
  } finally {
    clearTimeout(timer);
  }
}
