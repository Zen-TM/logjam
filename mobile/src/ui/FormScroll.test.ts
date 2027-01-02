// The full-screen forms' source, read as text: mobile/ has no renderer, and no
// keyboard to raise.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

// Every other form is in a sheet (mobile/DESIGN.md §6), so the screens folder is
// where a full-screen one goes.
const SCREENS = join(__dirname, "../screens");
const read = (path: string) => readFileSync(path, "utf8");

describe("a full-screen form", () => {
  // Mutation: draw LandingScreen's or ConsentGate's scroll as a `<ScrollView`.
  it("scrolls in a FormScroll, so the keyboard covers no field", () => {
    const forms = readdirSync(SCREENS)
      .filter((name) => name.endsWith(".tsx"))
      .map((name) => [name, read(join(SCREENS, name))] as const)
      .filter(
        ([, code]) =>
          /<(TextField|PasswordField|AccountForms)\b/.test(code) &&
          /<(ScrollView|FormScroll)\b/.test(code),
      );
    expect(forms.map(([name]) => name)).toEqual(
      expect.arrayContaining(["ConsentGate.tsx", "LandingScreen.tsx"]),
    );
    for (const [name, code] of forms)
      expect(code, name).not.toMatch(/<ScrollView\b/);
  });

  // Mutation: drop the `marginBottom`.
  it("ends at the keyboard's top", () => {
    expect(read(join(__dirname, "FormScroll.tsx"))).toContain(
      "marginBottom: keyboard",
    );
  });
});
