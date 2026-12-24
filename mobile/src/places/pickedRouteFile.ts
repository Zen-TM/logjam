import {
  IMPORT_ERRORS,
  MEDIA_SIZE_CAPS,
  readRouteFile,
  routeFileUpload,
} from "@logjam/shared";
import * as FileSystem from "expo-file-system/legacy";

import { fileSizeBytes } from "../imports/stagedFile";

/**
 * A picked route file, checked before anything is written. The picker takes any
 * file and its `size` is null from some providers, so the name and the cache
 * copy's own size are checked before a byte is read into memory.
 */
export async function readPickedRouteFile(asset: {
  name: string;
  uri: string;
}) {
  routeFileUpload(asset.name);
  if ((await fileSizeBytes(asset.uri)) > MEDIA_SIZE_CAPS.track)
    throw new Error(IMPORT_ERRORS.tooLarge);
  return readRouteFile(
    asset.name,
    await FileSystem.readAsStringAsync(asset.uri),
  );
}
