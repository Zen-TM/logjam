import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MediaItem } from "@logjam/shared";
import Lightbox from "./Lightbox";

// jsdom has no modal <dialog>.
HTMLDialogElement.prototype.showModal = function showModal() {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close = function close() {
  this.removeAttribute("open");
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 40));

const media = (id: string, mediaType = "image/jpeg") =>
  ({
    id,
    mediaType,
    filename: `${id}.${mediaType.split("/")[1]}`,
    displayUrl: `https://files.test/${id}`,
    thumbnailUrl: null,
  }) as unknown as MediaItem;
const three = [media("a"), media("b", "video/mp4"), media("c")];

function open(items: MediaItem[], startId: string) {
  const onClose = vi.fn();
  render(<Lightbox items={items} startId={startId} onClose={onClose} />);
  return onClose;
}
const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const swipe = (target: Element, fromX: number, toX: number, y = 0) => {
  fireEvent.touchStart(target, { touches: [{ clientX: fromX, clientY: y }] });
  fireEvent.touchEnd(target, {
    changedTouches: [{ clientX: toX, clientY: y }],
  });
};

describe("Lightbox on a phone", () => {
  // Mutation: drop `useBackLayer` from Lightbox: Back then leaves the page
  // under the photo and the photo stays.
  it("is closed by Back", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      media: query,
      matches: query.includes("max-width"),
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const onClose = open([media("a")], "a");
    await settle();
    history.back();
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });

  // Mutation: swap the signs in `onTouchEnd`, or drop its `dy` test.
  it("steps by a sideways swipe, and not by a vertical one", () => {
    open(three, "c");
    const dialog = screen.getByRole("dialog");
    swipe(dialog, 200, 100);
    expect(screen.getByText("1 / 3")).toBeTruthy();
    swipe(dialog, 100, 200);
    expect(screen.getByText("3 / 3")).toBeTruthy();
    fireEvent.touchStart(dialog, { touches: [{ clientX: 0, clientY: 0 }] });
    fireEvent.touchEnd(dialog, {
      changedTouches: [{ clientX: 60, clientY: 200 }],
    });
    expect(screen.getByText("3 / 3")).toBeTruthy();
  });

  // Mutation: drop `seeking` from `onTouchStart`.
  it("leaves a drag on a video's scrubber to the video", () => {
    open(three, "b");
    const video = document.querySelector("video")!;
    video.getBoundingClientRect = () => ({ bottom: 400 }) as DOMRect;
    swipe(video, 200, 100, 390);
    expect(screen.getByText("2 / 3")).toBeTruthy();
    swipe(video, 200, 100, 100);
    expect(screen.getByText("3 / 3")).toBeTruthy();
  });
});

describe("stepping", () => {
  // Mutation: clamp `step` instead of wrapping it.
  it("goes by the arrows from the item pressed, and wraps at both ends", () => {
    open(three, "c");
    expect(screen.getByRole("img", { name: "c.jpeg" })).toBeTruthy();
    press("Next attachment");
    expect(screen.getByRole("img", { name: "a.jpeg" })).toBeTruthy();
    press("Previous attachment");
    expect(screen.getByText("3 / 3")).toBeTruthy();
  });

  // Mutation: drop the modifier test (Alt+Left is the browser's Back), or the
  // video test (its own arrows seek).
  it("goes by the arrow keys, bar the browser's own and a focused video's", () => {
    open(three, "a");
    const dialog = screen.getByRole("dialog");
    fireEvent.keyDown(dialog, { key: "ArrowLeft", altKey: true });
    expect(screen.getByText("1 / 3")).toBeTruthy();
    fireEvent.keyDown(dialog, { key: "ArrowRight" });
    fireEvent.keyDown(document.querySelector("video")!, { key: "ArrowRight" });
    expect(screen.getByText("2 / 3")).toBeTruthy();
    fireEvent.keyDown(dialog, { key: "ArrowLeft" });
    expect(screen.getByText("1 / 3")).toBeTruthy();
  });

  // Mutation: drop the `key` on Slide, or draw every item and hide the rest.
  it("takes the last video off the page, so it stops", () => {
    const videos = [media("v", "video/mp4"), media("w", "video/mp4")];
    open(videos, "v");
    const first = document.querySelector("video")!;
    press("Next attachment");
    expect(first.isConnected).toBe(false);
    expect(document.querySelectorAll("video")).toHaveLength(1);
  });

  // Mutation: drop `onStrayKeyDown`.
  it("still hears the keys once a focused video has gone", () => {
    const behind = vi.fn();
    document.addEventListener("keydown", behind);
    const onClose = open(three, "b");
    const video = document.querySelector("video")!;
    video.tabIndex = 0;
    video.focus();
    swipe(screen.getByRole("dialog"), 200, 100);
    expect(document.activeElement).toBe(document.body);
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(screen.getByText("1 / 3")).toBeTruthy();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
    expect(behind).not.toHaveBeenCalled();
    document.removeEventListener("keydown", behind);
  });

  // Mutation: keep `failed` in Lightbox rather than in the keyed Slide.
  it("passes a file that failed to load", () => {
    open(three, "a");
    fireEvent.error(screen.getByRole("img", { name: "a.jpeg" }));
    expect(screen.getByText("Couldn't load a.jpeg.")).toBeTruthy();
    press("Previous attachment");
    expect(screen.getByRole("img", { name: "c.jpeg" })).toBeTruthy();
  });

  // Mutation: draw the arrows and the count whatever `count` is.
  it("offers nothing to step to when there is one item", () => {
    open([media("a")], "a");
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.queryByText("1 / 1")).toBeNull();
  });
});

describe("closing", () => {
  // Mutation: drop `stopPropagation` in `onKey`, or the focus return.
  it("takes Escape for itself and gives focus back to what opened it", () => {
    const behind = vi.fn();
    document.addEventListener("keydown", behind);
    const opener = document.body.appendChild(document.createElement("button"));
    opener.focus();
    const onClose = open(three, "a");
    const close = screen.getByRole("button", { name: "Close" });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
    expect(behind).not.toHaveBeenCalled();
    cleanup();
    expect(document.activeElement).toBe(opener);
    opener.remove();
    document.removeEventListener("keydown", behind);
  });
});
