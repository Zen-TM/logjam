import {
  IMPORT_ERRORS,
  MEDIA_SIZE_CAPS,
  readRouteFile,
  routeFileUpload,
  type TripWayFile,
} from "@logjam/shared";
import * as FileSystem from "expo-file-system/legacy";

import { fileSizeBytes } from "../imports/stagedFile";

/**
 * A picked route file, checked before anything is written. The picker takes any
 * file and its `size` is null from some providers, so the name and the cache
 * copy's own size are checked before a byte is read into memory. `copy` is what
 * a trip would then hold (`isWayOnTrip`): under the name it uploads as, which a
 * `.json` has changed.
 */
export async function readPickedRouteFile(asset: {
  name: string;
  uri: string;
}) {
  routeFileUpload(asset.name);
  const sizeBytes = await fileSizeBytes(asset.uri);
  if (sizeBytes > MEDIA_SIZE_CAPS.track)
    throw new Error(IMPORT_ERRORS.tooLarge);
  const text = await FileSystem.readAsStringAsync(asset.uri);
  const upload = readRouteFile(asset.name, text);
  const copy: TripWayFile = { filename: upload.fileName, sizeBytes, text };
  return { ...upload, copy };
}
