import { getMediaDownloadUrls } from "../../../placeUtils";
import { triggerDownload } from "../../../download";

/** Hand back the file the user brought or recorded, byte for byte. */
export async function downloadWayFile(mediaId: string, fileName: string) {
  const { items } = await getMediaDownloadUrls([mediaId]);
  const url = items[0]?.displayUrl;
  if (!url) throw new Error("The file could not be fetched.");
  triggerDownload(url, fileName);
}
