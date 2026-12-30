import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type BulkSharePlan, WAY_IMPORT } from "@logjam/shared";
import RoutesPanel from "./RoutesPanel";
import type { ComponentProps } from "react";

const toast = vi.hoisted(() => ({ done: vi.fn(), error: vi.fn() }));
// Refuses three, so the test of it draws three rows and not hundreds. The real
// rule's test is shared's bulkShareReport.test.ts.
vi.mock("@logjam/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@logjam/shared")>()),
  bulkShareRefusal: (plan: BulkSharePlan) =>
    plan.shares.length > 2 ? "Too many" : null,
}));

vi.mock("../../feedback/ToastProvider", () => ({
  useToast: () => toast,
}));

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
Element.prototype.scrollIntoView = () => {};
HTMLDialogElement.prototype.showModal = function () {
  this.open = true;
};
HTMLDialogElement.prototype.close = function () {
  this.open = false;
};
Object.assign(HTMLElement.prototype, {
  showPopover(this: HTMLElement) {
    this.removeAttribute("popover");
  },
  hidePopover() {},
  togglePopover() {},
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.clearAllMocks();
});

const triggerDownload = vi.hoisted(() => vi.fn());
const downloadBlob = vi.hoisted(() => vi.fn());
const deleteRoute = vi.hoisted(() => vi.fn());
const deleteMedia = vi.hoisted(() => vi.fn());
const bulkShare = vi.hoisted(() => vi.fn());
const sendCopyOfMedia = vi.hoisted(() => vi.fn());
vi.mock("../../../download", () => ({ triggerDownload, downloadBlob }));
vi.mock("../../../placeUtils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../placeUtils")>()),
  deleteRoute,
  deleteMedia,
  bulkShare,
  sendCopyOfMedia,
  getMediaDownloadUrls: async () => ({
    items: [{ displayUrl: "https://example.com/m1" }],
  }),
}));

const draw = (props: Partial<ComponentProps<typeof RoutesPanel>> = {}) => {
  const onImportWay = vi.fn();
  render(
    <RoutesPanel
      routes={[]}
      waysLoaded
      currentUserId="alice"
      friends={[]}
      standaloneFiles={[]}
      standaloneFilesError={null}
      onRetryStandaloneFiles={() => {}}
      places={[]}
      sharedPlaces={[]}
      onStartDrawingRoute={() => {}}
      onImportWay={onImportWay}
      onOpenWay={() => {}}
      onOpenPlace={() => {}}
      onWaysChanged={() => {}}
      {...props}
    />,
  );
  return onImportWay;
};

describe("the Ways list's import", () => {
  // Mutation: point the Add menu's import back at the CSV importer, or leave
  // its old "Import from CSV" label.
  it("offers a GPX, KML or GeoJSON file, never a CSV, from the Add menu", () => {
    const onImportWay = draw();
    fireEvent.click(screen.getByRole("button", { name: /^Add/ }));
    expect(screen.queryByRole("menuitem", { name: /CSV/ })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: WAY_IMPORT.menu }));
    expect(onImportWay).toHaveBeenCalledTimes(1);
  });

  it("offers the same import from the empty state, under Logjam GPS's short name", () => {
    const onImportWay = draw();
    expect(screen.queryByText(/CSV/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: WAY_IMPORT.file }));
    expect(onImportWay).toHaveBeenCalledTimes(1);
  });
});

describe("a row's Download", () => {
  // Mutation: drop the "download" case from the row's verbs, so it falls
  // through to opening the way's page.
  it("downloads the file without opening the way", async () => {
    const onOpenWay = vi.fn();
    draw({
      onOpenWay,
      standaloneFiles: [
        {
          id: "m1",
          filename: "walk.gpx",
          displayName: "Walk",
          origin: "track",
          metadata: {},
          linkedPlaceId: null,
          createdAt: "2026-01-01T00:00:00.000Z",
        } as never,
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: /^Actions for/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Download" }));
    await vi.waitFor(() =>
      expect(triggerDownload).toHaveBeenCalledExactlyOnceWith(
        "https://example.com/m1",
        expect.stringContaining("Walk"),
      ),
    );
    expect(onOpenWay).not.toHaveBeenCalled();
  });
});

describe("a route row's export", () => {
  // Mutation: return false for the export verbs in useWayFileVerbs, so they
  // fall through to opening the way's page.
  it.each(["GPX", "KML"])("saves %s without opening the way", (format) => {
    const onOpenWay = vi.fn();
    draw({
      onOpenWay,
      routes: [
        {
          id: "r1",
          ownerId: "alice",
          createdAt: "2026-01-01T00:00:00.000Z",
          name: "Ridge",
          points: [
            [150, -33],
            [150.01, -33.01],
          ],
        } as never,
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: /^Actions for/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: new RegExp(format) }));
    expect(downloadBlob).toHaveBeenCalledWith(
      expect.any(Blob),
      `Ridge.${format.toLowerCase()}`,
    );
    expect(onOpenWay).not.toHaveBeenCalled();
  });
});

describe("selecting ways", () => {
  const line = [
    [150, -33],
    [150.01, -33.01],
  ];
  const mixed = {
    routes: [
      {
        id: "r1",
        ownerId: "alice",
        createdAt: "2026-01-01T00:00:00.000Z",
        name: "Ridge",
        points: line,
        placeId: "p1",
      },
      {
        id: "r2",
        ownerId: "bob",
        createdAt: "2026-01-01T00:00:00.000Z",
        name: "Bobs",
        points: line,
        placeId: null,
      },
    ] as never,
    standaloneFiles: [
      {
        id: "m1",
        filename: "walk.gpx",
        displayName: "Walk",
        origin: "track",
        metadata: {},
        linkedPlaceId: null,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ] as never,
    places: [{ id: "p1", name: "Made-up Gully", ownerId: "alice" }] as never,
  };
  const pickBoth = () => {
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Ridge" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Walk" }));
  };
  const confirm = () => {
    // The bar's Delete, then the dialog's.
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Delete",
      }),
    );
  };

  // Mutation: send every kind to deleteMedia, or drop the place from the
  // confirm.
  it("deletes each kind through its own endpoint, naming the place left without a route", async () => {
    const onWaysChanged = vi.fn();
    draw({ ...mixed, onWaysChanged });
    pickBoth();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(screen.getByText("Delete 2 ways?")).toBeTruthy();
    expect(screen.getByText(/Made-up Gully will lose this route/)).toBeTruthy();
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Delete",
      }),
    );
    await vi.waitFor(() => expect(onWaysChanged).toHaveBeenCalledTimes(1));
    expect(deleteRoute).toHaveBeenCalledExactlyOnceWith("r1");
    expect(deleteMedia).toHaveBeenCalledExactlyOnceWith("m1");
    expect(toast.done).toHaveBeenCalledWith("Deleted 2 ways.");
    expect(screen.queryByText("2 selected")).toBeNull();
  });

  // Mutation: drop the `!way.shared` filter, or the tile's own check of it.
  it("never picks a way a friend shared, by tile or by Ctrl+A", () => {
    draw(mixed);
    expect(screen.queryByRole("checkbox", { name: "Select Bobs" })).toBeNull();
    const ridge = screen.getByRole("checkbox", { name: "Select Ridge" });
    expect(screen.queryByText(/^Shift-click to select/)).toBeNull();
    fireEvent.click(ridge);
    expect(screen.getByText(/^Shift-click to select/)).toBeTruthy();
    fireEvent.keyDown(ridge.closest("[data-way-key]")!, {
      key: "a",
      ctrlKey: true,
    });
    expect(screen.getByText("2 selected")).toBeTruthy();
  });

  // Mutation: send the file with no batchId, or a batchId of its own; or call
  // bulkShare first.
  it("shares routes and sends files as one action, the share call last", async () => {
    bulkShare.mockResolvedValue({
      granted: 1,
      alreadyShared: 0,
      ineligible: 0,
    });
    draw({ ...mixed, friends: [{ id: "bob", username: "bob" }] as never });
    pickBoth();
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText(/^1 item will be shared/)).toBeTruthy();
    expect(dialog.getByText(/you can't take them back/)).toBeTruthy();
    fireEvent.click(dialog.getByRole("checkbox", { name: "bob" }));
    expect(bulkShare).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole("button", { name: "Send with 1 friend" }));
    await vi.waitFor(() =>
      expect(toast.done).toHaveBeenCalledWith("Shared 1 item and sent 1 copy."),
    );
    const [args] = bulkShare.mock.calls[0];
    expect(args).toMatchObject({
      items: [{ entityType: "route", entityId: "r1" }],
      recipientIds: ["bob"],
      copyCount: 1,
    });
    expect(sendCopyOfMedia).toHaveBeenCalledExactlyOnceWith(
      "m1",
      ["bob"],
      args.batchId,
    );
    expect(sendCopyOfMedia.mock.invocationCallOrder[0]).toBeLessThan(
      bulkShare.mock.invocationCallOrder[0],
    );
  });

  // Mutation: drop `shareRefusal` from the Share verb.
  it("offers no Share of a selection the shared rule refuses", () => {
    draw({
      routes: Array.from({ length: 3 }, (_, i) => ({
        id: `r${i}`,
        ownerId: "alice",
        createdAt: "2026-01-01T00:00:00.000Z",
        name: `Line ${i}`,
        points: line,
        placeId: null,
      })) as never,
    });
    const first = screen.getByRole("checkbox", { name: "Select Line 0" });
    fireEvent.click(first);
    fireEvent.keyDown(first.closest("[data-way-key]")!, {
      key: "a",
      ctrlKey: true,
    });
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(first);
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  // Mutation: count a rejected delete as done.
  it("says how many went when one fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    deleteMedia.mockRejectedValueOnce(new Error("offline"));
    draw(mixed);
    pickBoth();
    confirm();
    await vi.waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Deleted 1 of 2 ways. The rest didn't go through.",
      ),
    );
    expect(toast.done).not.toHaveBeenCalled();
  });
});
