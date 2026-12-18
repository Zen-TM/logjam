import { beforeEach, describe, expect, it, vi } from "vitest";

import { pickMedia } from "./pickMedia";

// "Choose from library" opens the system Photo Picker with no media permission:
// Google Play allows READ_MEDIA_IMAGES/VIDEO only where the picker can't do
// the job, and on Android 12 and older a permission ask here would prompt for
// storage the picker doesn't need. The manifest check can't see a JS ask.
//
// Mutation that turns it red: put the `getMediaLibraryPermissionsAsync` /
// `requestMediaLibraryPermissionsAsync` step back in front of
// `launchImageLibraryAsync` in `pickMedia`.
const picker = vi.hoisted(() => ({
  launchImageLibraryAsync: vi.fn(),
  launchCameraAsync: vi.fn(),
  getCameraPermissionsAsync: vi.fn(),
  getMediaLibraryPermissionsAsync: vi.fn(),
  requestMediaLibraryPermissionsAsync: vi.fn(),
}));

vi.mock("expo-image-picker", () => picker);
vi.mock("expo-media-library/legacy", () => ({
  getPermissionsAsync: vi.fn(),
  requestPermissionsAsync: vi.fn(),
  saveToLibraryAsync: vi.fn(),
}));
vi.mock("../permissionAlert", () => ({ alertPermissionDenied: vi.fn() }));
vi.mock("./attachBatch", () => ({ libraryPickerOptions: () => ({}) }));
vi.mock("./galleryPreference", () => ({ savesCapturesToGallery: () => false }));

describe("choosing from the library", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    picker.launchImageLibraryAsync.mockResolvedValue({
      canceled: false,
      assets: [
        { uri: "file:///a.jpg", mimeType: "image/jpeg", fileName: "a.jpg" },
      ],
    });
  });

  it("opens the picker without asking for a media permission", async () => {
    const files = await pickMedia("library", "photo");
    expect(picker.launchImageLibraryAsync).toHaveBeenCalledTimes(1);
    expect(picker.getMediaLibraryPermissionsAsync).not.toHaveBeenCalled();
    expect(picker.requestMediaLibraryPermissionsAsync).not.toHaveBeenCalled();
    expect(files).toEqual([
      { uri: "file:///a.jpg", mimeType: "image/jpeg", fileName: "a.jpg" },
    ]);
  });
});
