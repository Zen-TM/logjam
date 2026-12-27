import { describe, expect, it } from "vitest";
import {
  PLAN_DOCUMENT_MAX_BYTES,
  PLAN_DOCUMENTS,
  planDocumentKind,
  planDocumentProblem,
  planDocumentType,
  splitPlanFiles,
} from "./planFiles.js";

describe("what a plan takes beside its ways", () => {
  it("takes photos and PDFs, and no other type", () => {
    for (const mime of ["image/jpeg", "image/png", "image/webp"])
      expect(planDocumentKind(mime)).toBe("photo");
    expect(planDocumentKind("application/pdf")).toBe("pdf");
    for (const mime of [
      "video/mp4",
      "application/gpx+xml",
      "image/svg+xml",
      "text/html",
      "",
    ])
      expect(planDocumentKind(mime)).toBeNull();
  });

  // Mutation: read the extension whatever the picker reported, and a HEIC
  // named .jpg goes up as a JPEG no browser can draw.
  it("reads the extension only when the picker says nothing useful", () => {
    expect(planDocumentType("a.txt", "application/pdf")).toBe(
      "application/pdf",
    );
    for (const reported of ["", null, undefined, "application/octet-stream"]) {
      expect(planDocumentType("Notes.PDF", reported)).toBe("application/pdf");
      expect(planDocumentType("a.jpeg", reported)).toBe("image/jpeg");
      expect(planDocumentType("a.html", reported)).toBeNull();
      for (const name of ["pdf.", "pdf", ".pdf"])
        expect(planDocumentType(name, reported)).toBeNull();
    }
    expect(planDocumentType("a.jpg", "image/heic")).toBeNull();
  });

  it("names the type before the size", () => {
    expect(
      planDocumentProblem("image/png", PLAN_DOCUMENT_MAX_BYTES),
    ).toBeNull();
    expect(planDocumentProblem("image/png", PLAN_DOCUMENT_MAX_BYTES + 1)).toBe(
      PLAN_DOCUMENTS.tooBig,
    );
    expect(planDocumentProblem(null, PLAN_DOCUMENT_MAX_BYTES + 1)).toBe(
      PLAN_DOCUMENTS.wrongType,
    );
  });

  it("parts a plan's files, every one on one side", () => {
    const files = ["application/pdf", "application/gpx+xml", "image/png"].map(
      (mediaType) => ({ item: { mediaType } }),
    );
    expect(splitPlanFiles(files)).toEqual({
      ways: [files[1]],
      documents: [files[0], files[2]],
    });
  });
});
