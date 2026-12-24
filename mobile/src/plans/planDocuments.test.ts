import { beforeEach, describe, expect, it, vi } from "vitest";
import { PLAN_DOCUMENT_MAX_BYTES, PLAN_DOCUMENTS } from "@logjam/shared";

const io = vi.hoisted(() => ({
  uploadPlanFile: vi.fn(async () => {}),
  discardPickedFile: vi.fn(async () => {}),
  size: 10,
}));
vi.mock("./planFileUpload", () => ({ uploadPlanFile: io.uploadPlanFile }));
vi.mock("../sync/mediaUpload", () => ({
  discardPickedFile: io.discardPickedFile,
}));
vi.mock("../media/pickMedia", () => ({ pickMedia: vi.fn() }));
vi.mock("expo-document-picker", () => ({}));
vi.mock("expo-file-system/legacy", () => ({
  getInfoAsync: async () => ({ exists: true, size: io.size }),
}));
const { addPlanDocuments } = await import("./planDocuments");

const pdf = {
  uri: "file:///n",
  mimeType: "application/pdf",
  fileName: "n.pdf",
};
const shot = { uri: "file:///s" };
const video = { uri: "file:///v", mimeType: "video/mp4", fileName: "v.mp4" };

beforeEach(() => {
  vi.clearAllMocks();
  io.size = 10;
});

describe("addPlanDocuments", () => {
  it("adds each file and says so in one line", async () => {
    expect(await addPlanDocuments("p", [pdf, shot])).toEqual({
      message: "1 file and 1 photo added.",
      tone: "done",
    });
    // The camera gave neither a name nor a type.
    expect(io.uploadPlanFile).toHaveBeenCalledWith("p", {
      uri: "file:///s",
      sizeBytes: 10,
      filename: "Photo.jpg",
      mediaType: "image/jpeg",
    });
  });

  // Mutation: let one failure end the loop, or skip the discard when it does,
  // and the rest are lost, or the picker's copy stays outside every store.
  it("carries on past a file it can't take, dropping every picked copy", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await addPlanDocuments("p", [video, pdf])).toMatchObject({
      message: "1 of 2 added. 1 couldn't be added.",
      tone: "error",
    });
    expect(io.discardPickedFile.mock.calls).toEqual([
      ["file:///v"],
      ["file:///n"],
    ]);
  });

  it("says why the only file didn't go in", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await addPlanDocuments("p", [video])).toEqual({
      message: PLAN_DOCUMENTS.wrongType,
      tone: "error",
    });
    io.size = PLAN_DOCUMENT_MAX_BYTES + 1;
    expect((await addPlanDocuments("p", [pdf]))?.message).toBe(
      PLAN_DOCUMENTS.tooBig,
    );
    expect(io.uploadPlanFile).not.toHaveBeenCalled();
    expect(await addPlanDocuments("p", [])).toBeNull();
  });
});
