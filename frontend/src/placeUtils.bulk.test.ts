import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BulkPlaceRequest } from "./placeUtils";

const { bulkPlaceImport } = await import("./placeUtils");

const sent = vi.fn<(body: BulkPlaceRequest) => void>();

const row = (name: string) => ({
  data: { name, latitude: -33.5, longitude: 150.5, notes: "é".repeat(150_000) },
  resolution: { kind: "create" as const },
});

beforeEach(() => {
  vi.stubEnv("VITE_AUTH_MODE", "fake");
  vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as BulkPlaceRequest;
    sent(body);
    return new Response(
      JSON.stringify({
        batchId: body.importBatchId,
        created: body.rows.length,
        merged: 0,
        merges: [],
        skipped: 0,
        errors: [{ rowIndex: 0, message: "no" }],
        warnings: [{ rowIndex: 0, message: "cut" }],
      }),
    );
  });
});

describe("bulkPlaceImport", () => {
  // Mutation: send every row in one request, over the API's 1 MB body cap; or
  // leave a later request's row numbers counting from zero.
  it("splits long notes over requests and adds up what each made", async () => {
    const result = await bulkPlaceImport({
      importBatchId: "b",
      placeTypeId: "t",
      rows: ["a", "b", "c"].map(row),
    });
    // 300 kB of UTF-8 each: two to a request.
    expect(sent.mock.calls.map(([body]) => body.rows.length)).toEqual([2, 1]);
    expect(result.created).toBe(3);
    expect(result.errors.map((e) => e.rowIndex)).toEqual([0, 2]);
    expect(result.warnings.map((w) => w.rowIndex)).toEqual([0, 2]);
  });

  // Mutation: let a later request's failure throw, and what the earlier ones
  // saved is never reported.
  it("returns what was saved when a later request fails", async () => {
    sent.mockImplementationOnce(() => {});
    sent.mockImplementationOnce(() => {
      throw new Error("offline");
    });
    const body = {
      importBatchId: "b",
      placeTypeId: "t",
      rows: ["a", "b", "c"].map(row),
    };
    const result = await bulkPlaceImport(body);
    expect(result).toMatchObject({ created: 2, unsent: { count: 1 } });
  });

  it("throws when the first request fails", async () => {
    sent.mockImplementationOnce(() => {
      throw new Error("offline");
    });
    await expect(
      bulkPlaceImport({
        importBatchId: "b",
        placeTypeId: "t",
        rows: [row("a")],
      }),
    ).rejects.toThrow("offline");
  });
});
