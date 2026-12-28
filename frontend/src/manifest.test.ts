import { existsSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

// deploy-frontend.yml serves public/ `immutable` for a year under fixed names,
// so an installed Logjam Web would never see an edited manifest. Beside
// index.html, Vite names it by its content. Mutation: move it into public/.
it("the manifest index.html links is one the build names by its content", () => {
  const href = /<link rel="manifest" href="\/([^"]+)"/.exec(
    readFileSync("index.html", "utf8"),
  )?.[1];
  expect(href).toBeDefined();
  expect(existsSync(href!)).toBe(true);
  expect(existsSync(`public/${href}`)).toBe(false);
});
