// `pick()` alone: the hook is called outside React, so no sheet is ever open.
import { beforeEach, describe, expect, it, vi } from "vitest";

const device = vi.hoisted(() => ({
  pickVectorFile: vi.fn(),
  head: "%PDF-1.7",
  running: false,
  runGeoPdfImport: vi.fn(),
}));
vi.mock("react", () => ({
  useCallback: (fn: unknown) => fn,
  useMemo: (make: () => unknown) => make(),
  useRef: (current: unknown) => ({ current }),
  useState: (initial: unknown) => [
    typeof initial === "function" ? initial() : initial,
    () => {},
  ],
}));
vi.mock("react-native", () => ({}));
vi.mock("expo-crypto", () => ({}));
vi.mock("../places/linkablePlaces", () => ({}));
vi.mock("expo-file-system/legacy", () => ({
  EncodingType: { Base64: "base64" },
  readAsStringAsync: async () => btoa(device.head),
}));
vi.mock("../geopdf/importPipeline", () => ({}));
vi.mock("../geopdf/importRunner", () => ({
  isGeoPdfImportRunning: () => device.running,
  runGeoPdfImport: device.runGeoPdfImport,
}));
vi.mock("../theme", () => ({ makeStyles: () => () => ({}) }));
vi.mock("../places/placeTypeIcon", () => ({}));
vi.mock("../places/PlaceTypesEditor", () => ({
  usePlaceTypeForm: () => ({}),
}));
vi.mock("../sync/useSyncQueries", () => ({
  useMirrorPlaceTypes: () => ({}),
  useMirrorPlaces: () => ({}),
}));
vi.mock("../ui", () => ({ closedSheet: null }));
vi.mock("./saveImport", () => ({ createLiveImport: () => ({}) }));
vi.mock("./canyonList", () => ({}));
vi.mock("./vectorImports", () => ({ pickVectorFile: device.pickVectorFile }));

const { useImportFlow } = await import("./useImportFlow");

const asset = { uri: "file:///map.pdf", name: "map.pdf" };
// eslint-disable-next-line react-hooks/rules-of-hooks -- React is mocked above
const flow = () => useImportFlow({ report: () => {} });

beforeEach(() => {
  device.running = false;
  device.pickVectorFile.mockReset().mockResolvedValue(asset);
});

describe("pick", () => {
  // Mutation: drop the `picking` guard, or clear it anywhere but in `finally`.
  it("opens one picker at a time and lets go when it closes or fails", async () => {
    const { pick } = flow();
    let cancel = () => {};
    device.pickVectorFile.mockReturnValueOnce(
      new Promise((resolve) => {
        cancel = () => resolve(null);
      }),
    );
    const first = pick();
    expect(await pick()).toBeNull();
    expect(device.pickVectorFile).toHaveBeenCalledTimes(1);
    cancel();
    await first;

    device.pickVectorFile.mockRejectedValueOnce(new Error("no picker"));
    await expect(pick()).rejects.toThrow("no picker");
    expect(await pick()).toBe("geoPdf");
  });

  // Mutation: answer "geoPdf" whether or not one is already importing.
  it("does not claim a GeoPDF the runner refuses", async () => {
    device.running = true;
    expect(await flow().pick()).toBeNull();
    // Still handed over: the runner is what says why.
    expect(device.runGeoPdfImport).toHaveBeenCalled();
  });
});
