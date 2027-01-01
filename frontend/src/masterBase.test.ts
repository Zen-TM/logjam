// Every read of /master/* goes to the build's map host; without one it stays on
// this origin, which local runs proxy.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { masterBase, masterPrefix } from "./masterBase";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("masterBase", () => {
  // Mutation: return `origin` alone, and the deployed build reads /master/*
  // from the web distribution.
  it("is the build's map host, else the origin", () => {
    vi.stubEnv("VITE_TILES_URL", "");
    expect(masterBase()).toBe(window.location.origin);
    expect(masterBase("https://app.example")).toBe("https://app.example");
    expect(masterPrefix()).toBe("");
    vi.stubEnv("VITE_TILES_URL", "https://tiles.example");
    expect(masterBase()).toBe("https://tiles.example");
    expect(masterBase("https://app.example")).toBe("https://tiles.example");
    expect(masterPrefix()).toBe("https://tiles.example");
  });

  // Mutation: write `${window.location.origin}/${archive.archivePath}` (or
  // `${input.origin}/…`, or a relative `fetch(`/${RAIN_PATH}`)`) in a map
  // reader. Production would serve it, slowly, from the wrong distribution, so
  // nothing else fails.
  it("is the only way a source file builds a map address", () => {
    const src = import.meta.dirname;
    const files = (readdirSync(src, { recursive: true }) as string[]).filter(
      (f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f),
    );
    // Each reads this origin for something Logjam Web serves itself.
    const ownOrigin: Record<string, number> = {
      "auth/oidc.ts": 1, // the sign-in return address
      "components/dialogs/GeoPdfDialog.tsx": 2, // the render's `origin`
      "components/map/Map.tsx": 2, // the NSW map's fonts and sprite
      "components/plans/PlanInvitePage.tsx": 1, // invite link
      "components/sidebar/panels/FriendsPanel.tsx": 1, // invite link
      "geoPdf/bench.ts": 2, // `origin`, and as masterBase's fallback
      "geoPdf/prefetch.ts": 1, // masterBase's fallback
      "geoPdf/render.ts": 3, // masterBase's fallback, and the sprite
      "masterBase.ts": 1,
    };
    const found: Record<string, number> = {};
    for (const file of files) {
      const text = readFileSync(join(src, file), "utf8");
      const n = text.match(/\b(location|input)\.origin\b/g)?.length;
      if (n) found[file] = n;
      expect(text, `${file}: a relative map read`).not.toMatch(
        /fetch\(\s*`\/\$\{/,
      );
    }
    expect(files.length).toBeGreaterThan(100);
    expect(found).toEqual(ownOrigin);
  });
});
