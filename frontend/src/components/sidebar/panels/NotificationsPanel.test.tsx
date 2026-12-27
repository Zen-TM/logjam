import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  areaExportFailed,
  areaExportTooLargeSentence,
  INBOX,
  pseudo,
  WAY_IMPORT,
} from "@logjam/shared";
import { withReadOverrides } from "../../../notificationReadOverrides";
import type { TNotification } from "../../../placeUtils";
import { ToastProvider } from "../../feedback/ToastProvider";
import NotificationsPanel from "./NotificationsPanel";

const api = vi.hoisted(() => ({
  markNotificationRead: vi.fn(async () => {}),
  acceptFileSend: vi.fn(),
}));
const plans = vi.hoisted(() => ({
  joinPlan: vi.fn(async () => {}),
  leavePlan: vi.fn(async () => {}),
  approveMember: vi.fn(async () => {}),
  removeMember: vi.fn(async () => {}),
}));
vi.mock("../../../plansApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../plansApi")>()),
  ...plans,
}));
vi.mock("../../../placeUtils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../placeUtils")>()),
  ...api,
}));

// jsdom has no ResizeObserver, scrollIntoView or modal <dialog>.
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    disconnect() {}
  },
);
Element.prototype.scrollIntoView = () => {};
// jsdom has no Popover API either, and treats a closed `popover` as
// unrendered: showing it drops the attribute.
Object.assign(HTMLElement.prototype, {
  showPopover(this: HTMLElement) {
    this.removeAttribute("popover");
  },
  hidePopover() {},
  togglePopover() {},
});
HTMLDialogElement.prototype.showModal = function showModal() {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close = function close() {
  this.removeAttribute("open");
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const announcement: TNotification = {
  id: "n1",
  type: "announcement",
  payload: {
    announcementId: "a1",
    title: "Track sharing is here",
    body: "You can now **share a track** with a friend.",
  },
  read: false,
  createdAt: new Date().toISOString(),
};

const noop = () => {};
const onImportFile = vi.fn<(file: File, sentBy: string | null) => boolean>(
  () => true,
);
const importRunning = vi.fn(() => false);

// Read marks really apply, as App's do, so a row read in Unread leaves it.
function Harness({
  rows,
  onOpenRoute = async () => true,
}: {
  rows: TNotification[];
  onOpenRoute?: (routeId: string) => Promise<boolean>;
}) {
  const [overrides, setOverrides] = useState<ReadonlyMap<string, boolean>>(
    new Map(),
  );
  const notifications = withReadOverrides(rows, overrides);
  return (
    <ToastProvider>
      <NotificationsPanel
        notifications={notifications}
        notificationsLoaded
        notificationsError={null}
        notificationsTotal={notifications.length}
        onRefetchNotifications={noop}
        onOverrideRead={(ids, read) =>
          setOverrides((prev) => {
            const next = new Map(prev);
            for (const id of ids) {
              if (read === null) next.delete(id);
              else next.set(id, read);
            }
            return next;
          })
        }
        onRefetchFriends={noop}
        onRefetchPlans={noop}
        setSelectedPlaceID={noop}
        setActivePanel={noop}
        onShowSharpened={noop}
        onImportFile={onImportFile}
        importRunning={importRunning}
        onTopoFlyTarget={noop}
        onOpenPlan={noop}
        onOpenRoute={onOpenRoute}
      />
    </ToastProvider>
  );
}

const renderPanel = (rows = [announcement]) => render(<Harness rows={rows} />);

// Opens a row's message from the Unread chip and closes it, as a keyboard user
// would: `fireEvent.click` moves no focus, so the row takes it first.
function readInUnread(title: string) {
  fireEvent.click(screen.getByRole("radio", { name: /^Unread/ }));
  const row = screen.getByRole("button", { name: title });
  row.focus();
  fireEvent.click(row);
  const dialog = screen.getByRole("dialog", { name: title });
  fireEvent.click(within(dialog).getAllByRole("button", { name: "Close" })[1]!);
}

describe("NotificationsPanel: an announcement", () => {
  // Mutation: drop `setMessageOf(n)` from `openNotification`, or the `setRead`
  // in the dialog's `onClose`.
  it("opens its message from the row and is read once it closes", () => {
    renderPanel();
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Track sharing is here" }),
    );

    const dialog = screen.getByRole("dialog", {
      name: "Track sharing is here",
    });
    expect(dialog.querySelector("strong")?.textContent).toBe("share a track");
    expect(api.markNotificationRead).not.toHaveBeenCalled();

    fireEvent.click(
      within(dialog).getAllByRole("button", { name: "Close" })[1]!,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.markNotificationRead).toHaveBeenCalledWith("n1", true);
  });

  // Mutation: drop the announcement's button from `rowFooter`.
  it("opens its message from the row's Read message button", () => {
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Read message" }));

    expect(
      screen.getByRole("dialog", { name: "Track sharing is here" }),
    ).toBeTruthy();
  });

  // Mutation: drop the "Read message" entry from `rowEntries`.
  it("opens its message from the row's ⋯", () => {
    renderPanel();
    fireEvent.click(
      screen.getByRole("button", { name: "Actions for Track sharing is here" }),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Read message" }));

    expect(
      screen.getByRole("dialog", { name: "Track sharing is here" }),
    ).toBeTruthy();
  });

  // Mutation: drop the refocus on close (focus falls to <body> with the row),
  // or pick the previous row before the next.
  it("in Unread, hands focus to the next row once it is read and leaves", () => {
    const older: TNotification = {
      ...announcement,
      id: "n2",
      payload: {
        ...announcement.payload,
        announcementId: "a2",
        title: "Older news",
      },
      createdAt: new Date(Date.now() - 60_000).toISOString(),
    };
    const oldest: TNotification = {
      ...older,
      id: "n3",
      payload: { ...older.payload, announcementId: "a3", title: "Oldest news" },
      createdAt: new Date(Date.now() - 120_000).toISOString(),
    };
    renderPanel([announcement, older, oldest]);
    readInUnread("Older news");

    expect(api.markNotificationRead).toHaveBeenCalledWith("n2", true);
    expect(screen.queryByRole("button", { name: "Older news" })).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Oldest news" }),
    );
  });

  // Mutation: drop the title fallback when no row is left.
  it("in Unread, hands focus to the Inbox title when it was the only row", () => {
    renderPanel();
    readInUnread("Track sharing is here");

    expect(api.markNotificationRead).toHaveBeenCalledWith("n1", true);
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: INBOX.title }),
    );
  });
});

const planRow = (type: string, payload: Record<string, unknown>) =>
  ({
    id: "n2",
    type,
    payload: { planId: "p1", planName: "Kanangra Walls loop", ...payload },
    read: false,
    createdAt: new Date().toISOString(),
  }) as TNotification;

// A plan's invite and a join request answer in the row, as a friend request
// does. Mutation: return null for either kind in `notificationActions`, or
// wire Accept on a join request to `joinPlan`.
describe("NotificationsPanel: plan questions", () => {
  it("accepts an invite from the row", async () => {
    renderPanel([planRow("plan_invited", { invitedByUsername: "carol" })]);
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    await vi.waitFor(() => expect(plans.joinPlan).toHaveBeenCalledWith("p1"));
  });

  it("accepts a join request from the row", async () => {
    renderPanel([
      planRow("plan_join_request", {
        requesterId: "u2",
        requesterUsername: "carol",
      }),
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    await vi.waitFor(() =>
      expect(plans.approveMember).toHaveBeenCalledWith("p1", "u2"),
    );
  });

  it("declines a join request after asking", async () => {
    renderPanel([
      planRow("plan_join_request", {
        requesterId: "u2",
        requesterUsername: "carol",
      }),
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(plans.removeMember).not.toHaveBeenCalled();
    const ask = screen.getByRole("alertdialog", { name: "Decline carol?" });
    fireEvent.click(within(ask).getByRole("button", { name: "Decline" }));
    await vi.waitFor(() =>
      expect(plans.removeMember).toHaveBeenCalledWith("p1", "u2", "requested"),
    );
  });
});

describe("NotificationsPanel: a shared route", () => {
  const shared: TNotification = {
    id: "n2",
    type: "item_shared",
    payload: { entityType: "route", entityId: "r1", sharedByUsername: "bob" },
    read: false,
    createdAt: new Date().toISOString(),
  };

  // Mutation: drop the `way` branch from `goTo`, and the tap opens nothing.
  it("opens the route when the row is tapped, and reads it", () => {
    const onOpenRoute = vi.fn(async () => true);
    render(<Harness rows={[shared]} onOpenRoute={onOpenRoute} />);
    fireEvent.click(
      screen.getByRole("button", { name: "bob shared a route with you" }),
    );
    expect(onOpenRoute).toHaveBeenCalledWith("r1");
    expect(api.markNotificationRead).toHaveBeenCalledWith("n2", true);
  });

  // Mutation: ignore the false return, and a revoked share fails silently.
  it("says so when the route is gone", async () => {
    render(<Harness rows={[shared]} onOpenRoute={async () => false} />);
    fireEvent.click(
      screen.getByRole("button", { name: "bob shared a route with you" }),
    );
    expect(await screen.findByText("This was removed.")).toBeTruthy();
  });
});

describe("NotificationsPanel: a failed export", () => {
  const failed: TNotification = {
    id: "n9",
    type: "topo_export_complete",
    payload: {
      format: "gpkg",
      status: "failed",
      errorMessage: areaExportFailed(),
    },
    read: false,
    createdAt: new Date().toISOString(),
  };

  // Mutation: drop the failed-export branch of `rowFooter`, or open anything
  // but the bug form.
  it("offers Report a bug, since there is no support to contact", () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    renderPanel([failed]);
    fireEvent.click(screen.getByRole("button", { name: "Report a bug" }));
    expect(open).toHaveBeenCalledWith(
      expect.stringContaining("/issues/new?template=bug.yml"),
      "_blank",
      "noopener,noreferrer",
    );
    open.mockRestore();
  });

  // The worker stores its sentence in English, so it is recognised whatever
  // language Logjam Web runs in. Mutation: compare against `areaExportFailed()`
  // directly in NotificationsPanel.tsx, and no button shows in en-XA.
  it("offers Report a bug for the English the worker stored, in any language", () => {
    const languageOf = globalThis as { LOGJAM_LANGUAGE?: string };
    languageOf.LOGJAM_LANGUAGE = "en-XA";
    try {
      renderPanel([
        {
          ...failed,
          payload: {
            ...failed.payload,
            errorMessage: "This map couldn't be made. Start it again.",
          },
        },
      ]);
      expect(
        screen.getByRole("button", { name: pseudo("Report a bug") }),
      ).toBeTruthy();
    } finally {
      delete languageOf.LOGJAM_LANGUAGE;
    }
  });

  // Mutation: show the button for any failed export, and a row that already
  // says "Choose a smaller area" also offers a bug report.
  it("leaves it off a failure that says what to do", () => {
    renderPanel([
      {
        ...failed,
        payload: {
          ...failed.payload,
          errorMessage: areaExportTooLargeSentence(),
        },
      },
    ]);
    expect(screen.queryByRole("button", { name: "Report a bug" })).toBeNull();
  });
});

// Mutation: drop the `import` branch of `answer`, and Import declines the send.
describe("NotificationsPanel: a sent route file", () => {
  const sent: TNotification = {
    id: "n10",
    type: "file_sent",
    payload: { fileSendId: "f1", filename: "Ridge.gpx", sentByUsername: "bob" },
    read: true,
    createdAt: new Date().toISOString(),
  };

  it("accepts it and hands the bytes to the Ways import", async () => {
    api.acceptFileSend.mockResolvedValue({
      downloadUrl: "https://s3.test/x",
      filename: "Ridge.gpx",
    });
    const fetched = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("<gpx/>"));
    renderPanel([sent]);
    expect(screen.getByRole("button", { name: "Download" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await vi.waitFor(() => expect(onImportFile).toHaveBeenCalled());
    const [file, sender] = onImportFile.mock.calls[0];
    expect([file.name, await file.text(), sender]).toEqual([
      "Ridge.gpx",
      "<gpx/>",
      "bob",
    ]);
    fetched.mockRestore();
  });

  // Mutation: accept before asking whether an import runs, and the send is
  // spent on bytes that are then dropped.
  it("refuses, and says why, while another import runs", async () => {
    importRunning.mockReturnValueOnce(true);
    renderPanel([sent]);
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    expect(await screen.findByText(WAY_IMPORT.running)).toBeTruthy();
    expect(api.acceptFileSend).not.toHaveBeenCalled();
    expect(onImportFile).not.toHaveBeenCalled();
  });

  // Mutation: ignore `onImportFile`'s answer, and a file fetched after a pick
  // started is dropped without a word.
  it("says so when an import started while it was fetching", async () => {
    api.acceptFileSend.mockResolvedValue({
      downloadUrl: "https://s3.test/x",
      filename: "Ridge.gpx",
    });
    const fetched = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("<gpx/>"));
    onImportFile.mockReturnValueOnce(false);
    renderPanel([sent]);
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    expect(await screen.findByText(WAY_IMPORT.running)).toBeTruthy();
    fetched.mockRestore();
  });
});
