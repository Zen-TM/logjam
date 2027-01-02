import { describe, expect, it } from "vitest";

import { cacheEntryLabel, wipeFailureCause } from "./wipeFailure";

describe("why a wipe step failed", () => {
  // Mutation: return `err.message` from wipeFailureCause, or the entry itself
  // from cacheEntryLabel, and a made-up place's name is shown and sent.
  it("says what went wrong without the file's name", () => {
    const err = new Error(
      "Call to function 'ExponentFileSystem.deleteAsync' has been rejected.\n" +
        "→ Caused by: java.io.IOException: Unable to delete file: " +
        "/data/user/0/earth.logjam.gps/cache/DocumentPicker/Secret Falls.gpx",
    );
    expect(wipeFailureCause(err)).toBe("unable to delete file");
    expect(wipeFailureCause(new Error("Secret Falls"))).toBe("error");
    expect(wipeFailureCause("Secret Falls")).toBe("error");
    expect(cacheEntryLabel("Secret Falls.gpx")).toBe("other");
    expect(cacheEntryLabel("image_cache")).toBe("image_cache");
  });
});
