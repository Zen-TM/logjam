import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

// Two media rows can hold one stored file, so an account's rows are deleted in
// one place, which knows when the file may go too. The others: a plan's rows
// never share a file, and an account delete takes every row an account has.
//
// Mutation that turns it red: a `tx.media.delete(...)` in any other file.
it("deletes media rows only where a shared file is accounted for", () => {
  const src = join(__dirname, "..");
  const sites = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.ts$/.test(file) && !/test\.ts$|__/.test(file))
    .filter((file) =>
      /\bmedia\s*\.delete(Many)?\(|DELETE FROM media\b/.test(
        readFileSync(join(src, file), "utf8"),
      ),
    );
  expect(sites.sort()).toEqual([
    "lib/deleteMedia.ts",
    "lib/planItems.ts",
    "routes/users.ts",
  ]);
});
