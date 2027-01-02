import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, it, vi } from "vitest";

const captureMessage = vi.hoisted(() => vi.fn());
vi.mock("@sentry/react-native", () => ({ captureMessage }));

const { reportWipeFailure } = await import("./reportWipeFailure");
const read = (path: string) =>
  readFileSync(join(__dirname, "../..", path), "utf8");

// Mutation: drop the `captureMessage` call.
it("sends the codes as one warning", () => {
  reportWipeFailure(["plans: error", "cache/other: disk-full"]);
  expect(captureMessage).toHaveBeenCalledExactlyOnceWith(
    "wipe-incomplete:plans: error; cache/other: disk-full",
    "warning",
  );
});

// The consent sheet promises a report for a crash and for signing out, nothing
// else. Mutation: drop the call from App.tsx's `reportWipeIncomplete`, or add
// one to `wipeAllLocalData`, which a change of account at sign-in also runs.
it("is sent by signing out, and by nothing else", () => {
  expect(read("App.tsx")).toMatch(
    /reportWipeIncomplete: \(\{ failed, reasons \}\) => \{\s+reportWipeFailure\(reasons\);/,
  );
  for (const path of [
    "src/offline/wipeLocalData.ts",
    "src/auth/finishSignIn.ts",
  ])
    expect(read(path), path).not.toContain("reportWipeFailure");
});
