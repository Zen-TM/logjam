import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { MediaItem } from "@logjam/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import MediaGallery from "./MediaGallery";

const { deleteMedia } = vi.hoisted(() => ({ deleteMedia: vi.fn() }));
vi.mock("../../placeUtils", () => ({ deleteMedia }));

// jsdom has no modal <dialog>; the kit's Dialog calls both.
HTMLDialogElement.prototype.showModal = function showModal() {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close = function close() {
  this.removeAttribute("open");
};

// jsdom has no popover either; the row's menu needs it.
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
HTMLElement.prototype.showPopover = () => {};
HTMLElement.prototype.hidePopover = () => {};

afterEach(cleanup);

const track: MediaItem = {
  id: "t1",
  linkedType: "place",
  linkedId: "p1",
  mediaType: "application/gpx+xml",
  filename: "descent.gpx",
  fileSizeBytes: 10,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  displayUrl: "https://files.test/descent.gpx",
  thumbnailUrl: null,
  color: null,
  origin: null,
  displayName: null,
  metadata: {},
  sourceMediaId: null,
};

// frontend/DESIGN.md §3: a file to download is a `Row` with an href, and its
// one verb is behind the ⋯. Mutation that turns it red: draw the track as a
// bare anchor with its own delete button again.
describe("a track in the gallery is a row", () => {
  it("is a real link to the file, with its delete behind a menu", () => {
    render(
      <MediaGallery
        media={[track]}
        variant="tracks"
        canDelete
        onDeleted={() => {}}
      />,
    );
    // The row names the track; the extension belongs to the download only.
    // Mutation: pass `m.filename` as the row title and the name gains ".gpx".
    const link = screen.getByRole("link", { name: "descent" });
    expect(link.getAttribute("href")).toBe("https://files.test/descent.gpx");
    expect(link.getAttribute("download")).toBe("descent.gpx");
    expect(screen.queryByRole("button", { name: "Delete descent" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Actions for descent" }),
    ).toBeTruthy();
  });

  it("offers only Download to someone who cannot delete", () => {
    render(
      <MediaGallery
        media={[track]}
        variant="tracks"
        canDelete={false}
        onDeleted={() => {}}
      />,
    );
    expect(screen.getByRole("link", { name: "descent" })).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Actions for descent" }),
    );
    expect(screen.getAllByRole("menuitem", { hidden: true })).toHaveLength(1);
    expect(
      screen.getByRole("menuitem", { name: "Download", hidden: true }),
    ).toBeTruthy();
  });
});

describe("deleting a file", () => {
  // Mutation: close the confirm in `finally` rather than after the delete.
  it("keeps the confirm open, with the reason inside, when the delete fails", async () => {
    deleteMedia.mockRejectedValueOnce(new Error("offline"));
    const onDeleted = vi.fn();
    const photo = {
      ...track,
      id: "i1",
      mediaType: "image/jpeg",
      filename: "a.jpg",
    };
    render(
      <MediaGallery
        media={[photo]}
        variant="visual"
        canDelete
        onDeleted={onDeleted}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete a.jpg" }));
    const confirm = screen.getByRole("alertdialog");
    fireEvent.click(within(confirm).getByRole("button", { name: "Delete" }));

    await waitFor(() =>
      expect(within(confirm).getByText("Couldn't delete file.")).toBeTruthy(),
    );
    expect(screen.getByRole("alertdialog")).toBe(confirm);
    expect(onDeleted).not.toHaveBeenCalled();
  });
});

describe("the viewer", () => {
  // Mutation: pass `media` to Lightbox, and it steps onto the track.
  it("steps through the photos and never the tracks", () => {
    const photo = (id: string) => ({
      ...track,
      id,
      mediaType: "image/jpeg",
      filename: `${id}.jpg`,
    });
    render(
      <MediaGallery
        media={[photo("a"), track, photo("b")]}
        canDelete={false}
        onDeleted={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "View b.jpg" }));
    const viewer = screen.getByRole("dialog", { name: "Media preview" });
    expect(within(viewer).getByText("2 / 2")).toBeTruthy();
    fireEvent.click(
      within(viewer).getByRole("button", { name: "Next attachment" }),
    );
    expect(within(viewer).getByRole("img", { name: "a.jpg" })).toBeTruthy();
  });
});

// Mutations that turn these red: keep the row's href when it can draw, or
// drop Download from a menu that has no Delete.
describe("a track that can be drawn", () => {
  it("is drawn by its row, and downloads from a menu without Delete", () => {
    const onShowTrack = vi.fn();
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});
    render(
      <MediaGallery
        media={[track]}
        variant="tracks"
        canDelete={false}
        onDeleted={() => {}}
        onShowTrack={onShowTrack}
      />,
    );
    expect(screen.queryByRole("link")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "descent" }));
    expect(onShowTrack).toHaveBeenCalledWith(track);
    fireEvent.click(
      screen.getByRole("button", { name: "Actions for descent" }),
    );
    expect(
      screen.queryByRole("menuitem", { name: "Delete", hidden: true }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Download", hidden: true }),
    );
    expect(click).toHaveBeenCalledOnce();
    click.mockRestore();
  });
});
