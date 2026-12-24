import { expect, it, vi } from "vitest";

import { onGeoPdfImportToast, runGeoPdfImport } from "./importRunner";

vi.mock("react-native", () => ({
  AppState: {
    currentState: "active",
    addEventListener: () => ({ remove: () => {} }),
  },
}));
vi.mock("./importPipeline", () => ({
  GEOPDF_ERRORS: {},
  geoPdfErrorCode: () => null,
}));

// Mutation: log the error itself, or put its message in the toast.
it("never logs a failed import's message: it can carry the file's URI", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  const toast = vi.fn();
  onGeoPdfImportToast(toast);
  await runGeoPdfImport("Made-up map", async () => {
    throw new Error("Unsupported scheme for location 'content://x/Creek.pdf'");
  });
  expect(error.mock.calls).toEqual([["[geopdf]", "Error"]]);
  expect(toast.mock.calls).toEqual([
    [{ text: "Couldn't import that PDF.", tone: "error" }],
  ]);
});
