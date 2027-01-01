// Playwright's `test`, with every /master/* read answered 404 unless the spec
// stubs it (a page's own route is asked first), so no run reads the prod CDN,
// whatever server it is pointed at. Guard that specs import it:
// `no-restricted-imports` in eslint.config.js.
import { test as base } from "@playwright/test";

export * from "@playwright/test";
export const test = base.extend({
  context: async ({ context }, provide) => {
    await context.route("**/master/**", (route) =>
      route.fulfill({ status: 404 }),
    );
    await provide(context);
  },
});
