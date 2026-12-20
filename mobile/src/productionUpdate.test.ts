import { describe, expect, it } from "vitest";

import {
  branchRefusal,
  checkoutRefusal,
  productionRefusal,
} from "../scripts/check-production-update";
import { promote } from "../scripts/ota-publish";

// Rules 2 and 3 of docs/decisions/0023-ota-runtime-is-the-native-fingerprint.md.
describe("production OTA guard", () => {
  // Mutation: make branchRefusal accept any branch, or another version's.
  it("promotes only from the release branch of the package version", () => {
    expect(branchRefusal("release/mobile-v1.2.0", "1.2.0")).toBeNull();
    expect(branchRefusal("main", "1.2.0")).toMatch(/release\/mobile-v1\.2\.0/);
    // A hotfix keeps the build's version: a bumped package.json is refused.
    expect(branchRefusal("release/mobile-v1.2.0", "1.2.1")).not.toBeNull();
  });

  // Mutation: drop the descent condition from productionRefusal.
  it("promotes only a checkout that descends from the release tag", () => {
    expect(checkoutRefusal(true, "1.2.0")).toBeNull();
    expect(checkoutRefusal(false, "1.2.0")).toMatch(/mobile-v1\.2\.0/);
    const ok = { branch: "release/mobile-v1.2.0", fromTag: true };
    expect(productionRefusal(ok, "1.2.0")).toBeNull();
    expect(
      productionRefusal({ ...ok, fromTag: false }, "1.2.0"),
    ).not.toBeNull();
    expect(
      productionRefusal({ ...ok, branch: "main" }, "1.2.0"),
    ).not.toBeNull();
  });

  // Mutation: let promote write the production pointer with no guard, or with
  // one that refuses, or run the guard for another channel only.
  it("promotes to production only past the guard", async () => {
    const writes: string[] = [];
    const store = {
      get: () => {
        throw new Error("read before the guard");
      },
      put: (k: string) => writes.push(k),
      has: () => false,
    };
    const go = (productionGuard?: () => string | null) =>
      promote({
        store,
        from: "preview",
        to: "production",
        updateId: "00000000-0000-4000-8000-000000000001",
        certificate: "",
        now: () => "",
        productionGuard,
      });
    await expect(go()).rejects.toThrow(/no production guard/);
    await expect(go(() => "wrong branch")).rejects.toThrow(/wrong branch/);
    expect(writes).toEqual([]);
  });
});
