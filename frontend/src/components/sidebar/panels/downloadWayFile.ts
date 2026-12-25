import { t } from "@logjam/shared";
import { messageFromError } from "../../../errors/messageFromError";
import { useToast } from "../../feedback/ToastProvider";
import { getMediaDownloadUrls } from "../../../placeUtils";
import { triggerDownload } from "../../../download";

/** Hand back the file the user brought or recorded, byte for byte. */
export async function downloadWayFile(mediaId: string, fileName: string) {
  const { items } = await getMediaDownloadUrls([mediaId]);
  const url = items[0]?.displayUrl;
  if (!url) throw new Error("The file could not be fetched.");
  triggerDownload(url, fileName);
}

/** Download from a menu that stays where it is: the Ways list's rows and the
 *  map's pin sheet. */
export function useDownloadWay() {
  const toast = useToast();
  return async (way: { id: string; title: string }) => {
    try {
      await downloadWayFile(way.id, way.title);
    } catch (err) {
      console.error(err);
      toast.error(messageFromError(err, t`Couldn't download that file.`));
    }
  };
}
