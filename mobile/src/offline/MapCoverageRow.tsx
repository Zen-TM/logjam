// Whether an offline map covers a place or a way, with the one verb that saves
// one framed on it (mobile/DESIGN.md §8). Drawn on the page of the thing, so
// the answer to "will I have a map there?" is read before leaving signal.
import { useNavigation } from "@react-navigation/native";

import { BASEMAP_CATALOG, t } from "@logjam/shared";

import { useConnectivity } from "../map/connectivity";
import { boundsView } from "../map/basemapMeta";
import { readEffectiveBasemap } from "../map/basemapPreference";
import { Row } from "../ui";
import {
  coveredByOfflineMaps,
  heldBasemapIn,
  routeCoveredByOfflineMaps,
} from "./coveredByOfflineMaps";
import { coverageSubtitle } from "./coverageSubtitle";
import { useMapArtifacts } from "./useMapArtifacts";

export function MapCoverageRow({
  bbox,
  route,
  onSave,
}: {
  /** The ground to cover, `[west, south, east, north]`: what Save an offline map frames. */
  bbox: [number, number, number, number];
  /** A way's points: covered only when every point along it is. */
  route?: [number, number][];
  /** Leaves the page that holds the row (a sheet closes itself). */
  onSave?: () => void;
}) {
  const navigation = useNavigation();
  const online = useConnectivity() === "online";
  const { drawnArtifacts, loaded } = useMapArtifacts();
  // Nothing until the registry is read: "no map" is not yet known to be true.
  if (!loaded) return null;

  // Only what holds the basemap the map is drawn with over this ground counts: an imagery clip
  // is no help to a map open on Topo.
  const basemapId = readEffectiveBasemap(boundsView(bbox));
  const basemapName = BASEMAP_CATALOG.find((e) => e.id === basemapId)?.name;
  const held = heldBasemapIn(drawnArtifacts, basemapId, bbox);
  const covered = route
    ? routeCoveredByOfflineMaps(route, held)
    : coveredByOfflineMaps(bbox, held);
  if (covered)
    return (
      <Row
        icon="saveOffline"
        title={t`Offline map saved for this area`}
        subtitle={basemapName}
      />
    );
  // A card row like its neighbours (Coordinates, Open in maps): the whole card
  // is the verb, and the sentence says what is missing.
  return (
    <Row
      icon="saveOffline"
      title={t`Save an offline map`}
      subtitle={coverageSubtitle(online, basemapName)}
      disabled={!online}
      onPress={() => {
        onSave?.();
        // Every stack sits under the tabs, whose Map tab holds the framing
        // screen (the plan page's "Download the map for this area" goes
        // the same way).
        navigation.getParent()?.navigate("Map", {
          screen: "MapRegionDownload",
          params: { bounds: bbox },
        });
      }}
    />
  );
}
