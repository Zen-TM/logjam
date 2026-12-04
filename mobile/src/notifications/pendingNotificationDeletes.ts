import { removeCachedNotifications } from "../sync/notificationsCache";
import { enqueueNotificationDelete } from "../sync/outbox";
import { createPendingDeletes } from "./pendingDeletes";

/** What a delete is: off the cache now, told to the server by the outbox. */
export async function commitNotificationDelete(ids: string[]): Promise<void> {
  await removeCachedNotifications(ids);
  await enqueueNotificationDelete(ids);
}

/**
 * Swiped-away rows, hidden until their Undo toast ends. One for the app, not
 * the screen: the toast outlives the screen it was raised on, and so must the
 * delete it settles. Emptied by the wipe (`wipeLocalData.ts`).
 */
export const pendingDeletes = createPendingDeletes(commitNotificationDelete);

export const stopPendingNotificationDeletesForWipe = () =>
  pendingDeletes.clear();
