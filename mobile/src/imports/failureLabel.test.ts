import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { failureLabel } from "./failureLabel";

const source = (path: string) =>
  readFileSync(join(__dirname, "..", path), "utf8");

// Mutation: return the error's message.
it("names a failure without its message, whatever was thrown", () => {
  const err = new Error("Unsupported scheme for 'content://x/Creek.pdf'");
  expect(failureLabel(err)).toBe("Error");
  expect(failureLabel(Object.assign(err, { code: "ERR_X" }))).toBe("ERR_X");
  expect(failureLabel(undefined)).toBe("unknown");
  expect(failureLabel("content://x/Creek.pdf")).toBe("unknown");
});

describe("a file another app opens", () => {
  const screen = source("map/MapScreen.tsx");
  const handler = screen.slice(
    screen.indexOf("const handleIncomingUrl"),
    screen.indexOf("const onIncomingUrl"),
  );

  // Mutation: log `err` in handleIncomingUrl's catch.
  it("logs only the label", () => {
    expect(handler.match(/console\.\w+\(.*/g)).toEqual([
      'console.error("[incoming]", failureLabel(err));',
    ]);
  });

  // Mutation: read the head from the content:// URI, which expo refuses from
  // every provider but external storage.
  it("is read only once staged", () => {
    expect(handler).toContain("await withIncomingFile(");
    expect(handler).not.toMatch(/FileSystem\./);
  });
});
