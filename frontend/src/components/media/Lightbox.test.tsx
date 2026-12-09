import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MediaItem } from "@logjam/shared";
import Lightbox from "./Lightbox";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 40));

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
    const onClose = vi.fn();
    const item = {
      id: "m1",
      kind: "image",
      url: "https://example.test/a.jpg",
      thumbnailUrl: null,
      contentType: "image/jpeg",
      filename: "a.jpg",
    } as unknown as MediaItem;
    render(<Lightbox item={item} onClose={onClose} />);
    await settle();
    history.back();
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });
});
