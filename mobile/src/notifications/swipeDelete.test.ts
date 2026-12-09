import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { swipeDeletes } from "./swipeDelete";

describe("swipeDeletes", () => {
  // Mutation: lower COMMIT_FRACTION to 0.1, and a scroll that drifts sideways
  // deletes a notification.
  it("needs a real drag, either way", () => {
    expect(swipeDeletes(100, 0, 360)).toBe(false);
    expect(swipeDeletes(150, 0, 360)).toBe(true);
    expect(swipeDeletes(-150, 0, 360)).toBe(true);
  });

  // Mutation: drop the sign check, and a flick back toward the start deletes.
  it("lets a flick in the drag's direction go a shorter way", () => {
    expect(swipeDeletes(80, 1.2, 360)).toBe(true);
    expect(swipeDeletes(80, -1.2, 360)).toBe(false);
    expect(swipeDeletes(20, 1.2, 360)).toBe(false);
  });

  // Mutation: drop the width guard, and a row not yet laid out deletes on a touch.
  it("never deletes a row with no width yet", () => {
    expect(swipeDeletes(10, 2, 0)).toBe(false);
  });
});

// The rules in mobile/DESIGN.md §5 for a swiping row, held by reading source.
describe("the notification row's swipe", () => {
  const src = join(__dirname, "..");
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return files(path);
      return /\.tsx$/.test(name) && !/\.test\./.test(name) ? [path] : [];
    });
  const screen = readFileSync(
    join(src, "screens", "NotificationsScreen.tsx"),
    "utf8",
  );

  // Mutation: use `<SwipeToDelete` on another list's rows, and a row that
  // DESIGN.md says does not swipe starts deleting on a drag.
  it("is used by the inbox's row and nowhere else", () => {
    const users = files(src).filter((file) =>
      /<SwipeToDelete\b/.test(readFileSync(file, "utf8")),
    );
    expect(files(src).length).toBeGreaterThan(50);
    expect(users.map((file) => file.slice(src.length + 1))).toEqual([
      join("screens", "NotificationsScreen.tsx"),
    ]);
  });

  // Mutation: drop `enabled={!selecting}`, and a drag during a selection
  // deletes a row the user was picking.
  it("is off while a selection is running", () => {
    expect(screen).toContain("<SwipeToDelete enabled={!selecting}");
  });

  // Mutation: drop the `delete` action, and a screen reader, which cannot
  // swipe, can delete only through the ⋯ sheet.
  it("has a Delete action for a screen reader", () => {
    expect(screen).toContain('{ name: "delete", label: t`Delete` }');
    expect(screen).toContain('actionName === "delete"');
  });

  const shell = readFileSync(join(src, "AppShell.tsx"), "utf8");

  // Mutation: read the badge from the cache alone (drop the `hidden()`
  // argument), or drop the `subscribe`, and the More tab and the hub's Inbox
  // row drop when the Undo toast ends instead of at the swipe, and come back
  // late on Undo. What the count leaves out is held by notificationsCache.test.ts.
  it("counts the More tab's badge without the swiped rows, as they change", () => {
    expect(shell).toContain("getCachedUnreadCount(pendingDeletes.hidden())");
    expect(shell).toContain("pendingDeletes.subscribe(refreshUnread)");
  });

  // Mutation: go back to one `undoToast` state, and a second swipe before React
  // publishes the first toast replaces it: its row stays hidden until restart.
  it("keeps one Undo toast per swipe, so none is lost", () => {
    expect(screen).toContain("setUndoToasts((now) => [...now, ");
    expect(screen).toContain("<Toast\n          key={ticket}");
  });

  // Mutation: filter Clear read's cache removal by the visible list again, and
  // a read row swiped away in the Undo window is deleted by the server but not
  // from the cache: Undo brings back a row that no longer exists.
  it("clears read rows from the whole cache, hidden ones too", () => {
    expect(screen).toContain(
      "await removeCachedNotifications(\n        query.notifications.filter((n) => n.read)",
    );
  });
});
