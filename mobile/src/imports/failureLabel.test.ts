import { readFileSync } from "node:fs";
import { join } from "node:path";
import { IMPORT_ERRORS, IMPORT_SENTENCES } from "@logjam/shared";
import { describe, expect, it } from "vitest";

import { failureLabel, incomingFailureText } from "./failureLabel";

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

// Mutation: show `tooLarge` for any oversized file, and a 30 MB GPX is told the
// limit is 64 MB.
it("says the cap that refused the file", () => {
  const text = (message: string) =>
    incomingFailureText(new Error(message), "Over 64 MB.");
  expect(text("Over 64 MB.")).toBe("Over 64 MB.");
  expect(text(IMPORT_ERRORS.tooLarge)).toBe(IMPORT_SENTENCES.tooLarge);
  expect(text("content://x/Creek.pdf")).toBe("Couldn't import that file.");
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

  // Mutation: drop either half, and a file opened over another tab or page
  // leaves an invisible sheet that takes every touch. Drop `merge`, and
  // opening a file ends plan mode.
  it("brings the map to the front first", () => {
    const front = handler.indexOf("onIncomingFile();");
    expect(front).toBeGreaterThan(-1);
    expect(front).toBeLessThan(handler.indexOf("await "));
    expect(source("AppShell.tsx")).toMatch(
      /onIncomingFile=\{\(\) => \{[^}]*navigation\.popTo\("MapView", undefined, \{ merge: true \}\);\s*navigation\.getParent\(\)\?\.navigate\("Map"\);/,
    );
  });
});
