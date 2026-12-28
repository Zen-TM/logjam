import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// shared/DESIGN.md §10: abandoning a form that holds work confirms it, and
// `BottomSheet` does the asking when it is given `discard`. A form sheet is a
// file that renders `<BottomSheet` and a typed input: `<FormStack`,
// `<TextField`, `<PasswordField` or `<TextInput` itself, or a component or hook of another file
// that draws one (`PlanFormFields`, `usePlaceTypeForm`), however deep. It
// passes `discard=` to each sheet it draws. A sheet with nothing typed to
// lose says so where it is drawn: `discard={null}`. A `SearchField` is not typed work and does not make
// a sheet a form.
//
// Mutation: delete the `discard=` from `screens/SettingsScreen.tsx`.
const SRC = join(import.meta.dirname, "..");

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? files(join(dir, entry.name))
      : /\.tsx?$/.test(entry.name) && !entry.name.includes(".test.")
        ? [join(dir, entry.name)]
        : [],
  );
}

const sources = files(SRC).map((path) => ({
  rel: relative(SRC, path),
  code: readFileSync(path, "utf8"),
}));
const isSheet = (code: string) => /<BottomSheet\b/.test(code);
const typesInto = (code: string) =>
  /<(FormStack|TextField|PasswordField|TextInput)\b/.test(code);

// Components and hooks that draw a form in their own body, in a file that is
// not itself a sheet: one that draws a `<FormStack`, or a `*Form` that draws a
// `<TextField` or `<PasswordField` (`PlanFormFields`, `usePlaceTypeForm`, `RenameForm`), then the
// hooks that use one of those (`useTypeAttributesStep`). A search box, a filter
// or a table with an input is not a form, so a bare `<TextField` elsewhere
// does not count. Each exported function's body runs to the next one.
const bodies = sources
  .filter(({ code }) => !isSheet(code))
  .flatMap(({ code }) => code.split(/\bexport function /).slice(1))
  .flatMap((body) => {
    const name = body.match(/^\w+/)?.[0];
    return name ? [{ name, body }] : [];
  });
const formParts = new Set(
  bodies
    .filter(
      ({ name, body }) =>
        /<FormStack\b/.test(body) ||
        (/Form/.test(name) && /<(TextField|PasswordField)\b/.test(body)),
    )
    .map(({ name }) => name),
);
for (let grew = true; grew; ) {
  grew = false;
  for (const { name, body } of bodies) {
    if (
      /^use[A-Z]/.test(name) &&
      !formParts.has(name) &&
      [...formParts].some((part) => new RegExp(`\\b${part}\\b`).test(body))
    ) {
      formParts.add(name);
      grew = true;
    }
  }
}

describe("form sheets", () => {
  const forms = sources.filter(
    ({ code }) =>
      isSheet(code) &&
      (typesInto(code) ||
        [...formParts].some((name) => new RegExp(`\\b${name}\\b`).test(code))),
  );

  it("passes discard= to each BottomSheet it draws", () => {
    expect(formParts.has("PlanFormFields")).toBe(true);
    expect(formParts.has("usePlaceTypeForm")).toBe(true);
    expect(formParts.has("useTypeAttributesStep")).toBe(true);
    expect(forms.length).toBeGreaterThanOrEqual(24);
    expect(forms.map(({ rel }) => rel)).toContain("screens/SettingsScreen.tsx");
    // Counted per sheet, so a menu beside a form sheet in one file says its
    // own `discard={null}` and a second form there cannot hide behind the first.
    const count = (code: string, pattern: RegExp) =>
      code.match(pattern)?.length ?? 0;
    const missing = forms
      .filter(
        ({ code }) =>
          count(code, /\bdiscard=\{/g) < count(code, /<BottomSheet\b/g),
      )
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
