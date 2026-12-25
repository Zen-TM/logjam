import { IMPORT_ERRORS, isWayOnTrip, MEDIA_SIZE_CAPS } from "@logjam/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { readPickedRouteFile } from "./pickedRouteFile";

const getInfoAsync = vi.fn();
const readAsStringAsync = vi.fn(async (_uri: string) => "");
vi.mock("expo-file-system/legacy", () => ({
  getInfoAsync: (uri: string) => getInfoAsync(uri),
  readAsStringAsync: (uri: string) => readAsStringAsync(uri),
}));
vi.mock("../offline/localStores", () => ({ scratchFileUri: vi.fn() }));
vi.mock(
  "../../modules/logjam-pdf-renderer/src/LogjamPdfRendererModule",
  () => ({ default: {} }),
);

const pick = (name: string) =>
  readPickedRouteFile({ name, uri: "file:///cache/picked" });

beforeEach(() => {
  vi.clearAllMocks();
});

// Mutation: read the content before the extension or the size is checked.
describe("readPickedRouteFile", () => {
  it.each([
    ["clip.mp4", IMPORT_ERRORS.unsupportedExtension],
    ["area.kmz", IMPORT_ERRORS.kmzNotAttachable],
  ])("refuses %s by its name, unread", async (name, message) => {
    await expect(pick(name)).rejects.toThrow(message);
    expect(readAsStringAsync).not.toHaveBeenCalled();
  });

  it("refuses an oversized cache copy unread", async () => {
    getInfoAsync.mockResolvedValue({
      exists: true,
      size: MEDIA_SIZE_CAPS.track + 1,
    });
    await expect(pick("huge.gpx")).rejects.toThrow(IMPORT_ERRORS.tooLarge);
    expect(readAsStringAsync).not.toHaveBeenCalled();
  });

  // Mutation: build `copy` with `asset.name`, and the same `.json` goes on a
  // trip twice.
  it("knows a .json already on the trip by the name it uploaded as", async () => {
    const text = JSON.stringify({
      type: "LineString",
      coordinates: [
        [150.1, -33.1],
        [150.2, -33.2],
      ],
    });
    getInfoAsync.mockResolvedValue({ exists: true, size: text.length });
    readAsStringAsync.mockResolvedValueOnce(text);
    const { copy } = await pick("creek.json");
    const held = { filename: "creek.geojson", sizeBytes: text.length, text };
    expect(isWayOnTrip(copy, [held])).toBe(true);
  });
});
