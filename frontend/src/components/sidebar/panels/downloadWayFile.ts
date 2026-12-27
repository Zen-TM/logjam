import {
  exportFilename,
  GPX_MIME_TYPE,
  KML_MIME_TYPE,
  routeToGpx,
  routeToKml,
  t,
} from "@logjam/shared";
import { messageFromError } from "../../../errors/messageFromError";
import { useToast } from "../../feedback/ToastProvider";
import { getMediaDownloadUrls, type TRoute } from "../../../placeUtils";
import { downloadBlob, triggerDownload } from "../../../download";
import type { WayVerbId } from "./wayActions";

/** Hand back the file the user brought or recorded, byte for byte. */
export async function downloadWayFile(mediaId: string, fileName: string) {
  const { items } = await getMediaDownloadUrls([mediaId]);
  const url = items[0]?.displayUrl;
  if (!url) throw new Error("The file could not be fetched.");
  triggerDownload(url, fileName);
}

/** Export is made in the browser, from the route's geometry already here. */
export function exportRouteFile(route: TRoute, format: "gpx" | "kml") {
  const text = (format === "gpx" ? routeToGpx : routeToKml)(
    route.name,
    route.points,
  );
  downloadBlob(
    new Blob([text], {
      type: format === "gpx" ? GPX_MIME_TYPE : KML_MIME_TYPE,
    }),
    exportFilename(route.name, format),
  );
}

/**
 * The verbs that only save a file, run from a menu that stays where it is: the
 * Ways list's rows and the map's pin sheet. Returns false for any other verb,
 * which the menu handles itself.
 */
export function useWayFileVerbs(routes: readonly TRoute[]) {
  const toast = useToast();
  return (way: { id: string; title: string }, verb: WayVerbId): boolean => {
    if (verb === "download") {
      void downloadWayFile(way.id, way.title).catch((err: unknown) => {
        console.error(err);
        toast.error(messageFromError(err, t`Couldn't download that file.`));
      });
      return true;
    }
    if (verb !== "exportGpx" && verb !== "exportKml") return false;
    const route = routes.find((each) => each.id === way.id);
    if (route) exportRouteFile(route, verb === "exportGpx" ? "gpx" : "kml");
    return true;
  };
}
