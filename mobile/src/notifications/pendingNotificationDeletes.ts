import { removeCachedNotifications } from "../sync/notificationsCache";
import { enqueueNotificationDelete } from "../sync/outbox";
import { toastQueue } from "../ui";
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

/**
 * The tickets go first, so an Undo toast ending after this settles nothing; the
 * toasts go with them, because an Undo that does nothing is a lie on screen.
 * Guard: pendingNotificationDeletes.test.ts.
 */
export async function stopPendingNotificationDeletesForWipe(): Promise<void> {
  const cleared = pendingDeletes.clear();
  toastQueue.dropActions();
  await cleared;
}
