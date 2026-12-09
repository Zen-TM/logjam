import { describe, expect, it, vi } from "vitest";

const removeCachedNotifications = vi.hoisted(() => vi.fn(async () => {}));
const enqueueNotificationDelete = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../sync/notificationsCache", () => ({ removeCachedNotifications }));
vi.mock("../sync/outbox", () => ({ enqueueNotificationDelete }));
// The kit barrel reaches react-native; the queue itself is plain TypeScript.
vi.mock("../ui", async () => ({
  toastQueue: (await import("../ui/toastStore")).toastQueue,
}));

const { pendingDeletes, stopPendingNotificationDeletesForWipe } = await import(
  "./pendingNotificationDeletes"
);
const { toastQueue } = await import("../ui");

describe("the wipe's stop of pending notification deletes", () => {
  // Mutation: drop `toastQueue.dropActions()`, and a toast raised just before
  // sign-out keeps showing an Undo that does nothing; or call it before
  // `pendingDeletes.clear()`, and the dropped toast's end settles the delete
  // into the next account's outbox.
  it("takes the Undo toast away with the ticket, and sends nothing", async () => {
    const ticket = pendingDeletes.hide(["a"]);
    const entry = {
      owner: Symbol("screen"),
      message: {
        text: "Notification deleted.",
        tone: "done" as const,
        nonce: 1,
        action: { label: "Undo", onPress: () => {} },
      },
      onDismissed: vi.fn(() => void pendingDeletes.settle(ticket)),
    };
    toastQueue.publish(entry);
    expect(toastQueue.current()).toBe(entry);
    await stopPendingNotificationDeletesForWipe();
    expect(toastQueue.current()).toBeNull();
    expect(entry.onDismissed).toHaveBeenCalledTimes(1);
    expect(pendingDeletes.hidden().size).toBe(0);
    expect(removeCachedNotifications).not.toHaveBeenCalled();
    expect(enqueueNotificationDelete).not.toHaveBeenCalled();
  });
});
