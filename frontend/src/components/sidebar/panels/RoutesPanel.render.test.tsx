import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WAY_IMPORT } from "@logjam/shared";
import RoutesPanel from "./RoutesPanel";
import type { ComponentProps } from "react";

vi.mock("../../feedback/ToastProvider", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }),
}));

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
Element.prototype.scrollIntoView = () => {};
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
});

const triggerDownload = vi.hoisted(() => vi.fn());
const downloadBlob = vi.hoisted(() => vi.fn());
vi.mock("../../../download", () => ({ triggerDownload, downloadBlob }));
vi.mock("../../../placeUtils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../placeUtils")>()),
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
      placeTracks={[]}
      standaloneFiles={[]}
      standaloneFilesError={null}
      onRetryStandaloneFiles={() => {}}
      places={[]}
      sharedPlaces={[]}
      onStartDrawingRoute={() => {}}
      onImportWay={onImportWay}
      onOpenWay={() => {}}
      onOpenPlace={() => {}}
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
