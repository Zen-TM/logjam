import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// shared/DESIGN.md §10: abandoning a form that holds work confirms it, and
// `BottomSheet` does the asking when it is given `discard`. A form sheet is a
// file that renders `<BottomSheet` and a `<FormStack`, itself or through a
// component of a file with no sheet of its own; it passes `discard=`. A form of
// choices only, with no typed work to lose, says so where it is drawn:
// `discard={null}`.
//
// Mutation: delete the `discard=` line from `places/PlaceEditSheet.tsx`.
const SRC = join(import.meta.dirname, "..");

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? files(join(dir, entry.name))
      : /\.tsx$/.test(entry.name) && !entry.name.includes(".test.")
        ? [join(dir, entry.name)]
        : [],
  );
}

const sources = files(SRC).map((path) => ({
  rel: relative(SRC, path),
  code: readFileSync(path, "utf8"),
}));
const isSheet = (code: string) => /<BottomSheet\b/.test(code);
const hasForm = (code: string) => /<FormStack\b/.test(code);

// Components that draw a form in their own body, in a file that is not itself
// a sheet, e.g. `PlanFormFields`. Each exported function's body runs to the
// next one.
const formParts = new Set(
  sources
    .filter(({ code }) => !isSheet(code))
    .flatMap(({ code }) => code.split(/\bexport function /).slice(1))
    .filter(hasForm)
    .flatMap((body) => body.match(/^[A-Z]\w*/) ?? []),
);

describe("form sheets", () => {
  const forms = sources.filter(
    ({ code }) =>
      isSheet(code) &&
      (hasForm(code) ||
        [...code.matchAll(/<([A-Z]\w*)/g)].some(([, n]) => formParts.has(n))),
  );

  it("each passes discard= to BottomSheet", () => {
    expect(formParts.has("PlanFormFields")).toBe(true);
    expect(forms.length).toBeGreaterThanOrEqual(12);
    const missing = forms
      .filter(({ code }) => !/\bdiscard=\{/.test(code))
      .map(({ rel }) => rel);
    expect(missing).toEqual([]);
  });
});

// `BottomSheet` sends every exit through `leave`: the back gesture, the
// backdrop, the screen-reader dismiss, the x and `onBack` (the drag release
// calls `requestClose` when `discard` is set). Mutation: pass `onClose`
// straight to the x's `onPress`.
describe("BottomSheet exits", () => {
  const code = readFileSync(join(SRC, "ui/BottomSheet.tsx"), "utf8");

  it("routes each through the discard confirm", () => {
    expect(code).toContain("onRequestClose={closable ? requestClose");
    expect(code).toContain("onPress={closable ? requestClose");
    expect(code).toContain("onPress={requestClose}");
    expect(code).toContain("leave(onBack)");
    expect(code).not.toMatch(/onPress=\{(closable \? )?onClose\b/);
    expect(code).not.toContain("onRequestClose={closable ? onClose");
  });
});
