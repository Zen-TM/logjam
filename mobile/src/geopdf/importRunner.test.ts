import { expect, it, vi } from "vitest";

import { runGeoPdfImport } from "./importRunner";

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

// Red if the catch logs the error itself again.
it("never logs a failed import's message: it can carry the file's URI", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  await runGeoPdfImport("Made-up map", async () => {
    throw new Error("Unsupported scheme for location 'content://x/Creek.pdf'");
  });
  expect(error).toHaveBeenCalledWith("[geopdf]", "Error");
  expect(JSON.stringify(error.mock.calls)).not.toContain("Creek");
});
