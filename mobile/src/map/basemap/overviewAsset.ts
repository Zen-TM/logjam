// Installer for the bundled overview map (assets/basemap/overview.pmtiles, built
// by scripts/basemap/build-overview.sh): the whole world at z0-z3, which the map
// draws under everything offline (overzoomed past z3, through the source's
// maxzoom from OVERVIEW_MAX_ZOOM) so the zooms below a saved area's own are
// never blank.
//
// MapLibre needs a plain file for a `pmtiles://file://` source, and the asset's
// own localUri is in the cache directory, which the system may empty. So it is
// copied once under BASEMAP_ASSETS_DIR, after that installer has settled (it
// wipes the directory when its pin changes). The extract name in
// overviewVersion.ts is the marker: a new build or cut replaces the copy.
import { useEffect, useState } from "react";
import { Asset } from "expo-asset";
import { Directory, File } from "expo-file-system";

import { BASEMAP_ASSETS_DIR } from "../../offline/localStores";

import { ensureBasemapAssets } from "./basemapAssets";
import { OVERVIEW_EXTRACT } from "./overviewVersion";

async function installOverview(): Promise<string> {
  await ensureBasemapAssets();
  const dir = new Directory(BASEMAP_ASSETS_DIR, "overview");
  const marker = new File(dir, ".build");
  const target = new File(dir, "overview.pmtiles");
  if (
    target.exists &&
    marker.exists &&
    marker.textSync() === OVERVIEW_EXTRACT
  ) {
    return target.uri;
  }

  if (dir.exists) dir.delete();
  dir.create({ intermediates: true });

  const asset = Asset.fromModule(
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("../../../assets/basemap/overview.pmtiles"),
  );
  await asset.downloadAsync();
  if (!asset.localUri) {
    throw new Error("overview.pmtiles missing localUri after downloadAsync");
  }
  new File(asset.localUri).copy(target);
  // Written last: a copy that died halfway has no marker and is redone.
  marker.writeSync(OVERVIEW_EXTRACT);
  return target.uri;
}

let installPromise: Promise<string> | null = null;

function ensureOverview(): Promise<string> {
  if (!installPromise) {
    installPromise = installOverview().catch((err) => {
      installPromise = null;
      throw err;
    });
  }
  return installPromise;
}

/**
 * The overview's `file://` URI once it is on the phone; null while installing
 * or if that failed, in which case the map goes without it (a saved area and
 * the saved-ground marking do not depend on it).
 */
export function useOverviewUri(): string | null {
  const [uri, setUri] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    ensureOverview().then(
      (installed) => {
        if (alive) setUri(installed);
      },
      (err) => {
        console.error("overview map install failed", err);
      },
    );
    return () => {
      alive = false;
    };
  }, []);
  return uri;
}
