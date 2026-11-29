import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

import { spacing } from "./theme";

// Rules of mobile/DESIGN.md that a lint rule or a scan of the source holds, so
// they are not followed by memory.
//
// Mutations that turn it red: give `cellChosen` in `places/PlaceTypesEditor.tsx`
// a `borderWidth`; write `emitToast(err.message, "error")` anywhere; put a hex
// colour in a file under `src/map`.
const SRC = __dirname;
const STATE_STYLE =
  /^\s*\w*(Chosen|Selected|Active|Checked|Focused|Pressed|Current|On)\w*:\s*\{[^}]*borderWidth/m;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.(test|d)\./.test(entry.name)
      ? [path]
      : [];
  });
}

async function lint(code: string, filePath: string) {
  const eslint = new ESLint({ cwd: join(SRC, "..") });
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages.filter((m) => m.ruleId === "no-restricted-syntax");
}

describe("a card's border width never changes with state", () => {
  // Fabric drops the children of a rounded `overflow: hidden` card when its
  // border width changes. A style named for a state may change the colour only.
  it("holds for every style named for a state", () => {
    const offenders = sources(SRC)
      .filter((path) => STATE_STYLE.test(readFileSync(path, "utf8")))
      .map((path) => relative(SRC, path));
    expect(offenders).toEqual([]);
  });

  it("recognises the shape it forbids", () => {
    expect(
      STATE_STYLE.test("  cellChosen: { borderWidth: 2, borderColor: x },"),
    ).toBe(true);
  });
});

describe("words a user reads are ours", () => {
  it("bans an error's message in a toast or in JSX", async () => {
    const toast = await lint(
      "emitToast(err.message, 'error');\n",
      "src/screens/Probe.tsx",
    );
    const jsx = await lint(
      "export const A = () => <Text>{error.message}</Text>;\n",
      "src/screens/Probe.tsx",
    );
    expect(toast).toHaveLength(1);
    expect(jsx).toHaveLength(1);
  }, 60_000);

  it("leaves a style named message alone", async () => {
    const messages = await lint(
      "export const A = () => <Text style={styles.message}>x</Text>;\n",
      "src/screens/Probe.tsx",
    );
    expect(messages).toEqual([]);
  }, 60_000);
});

describe("a colour on the map is a token", () => {
  it("bans a hex literal anywhere outside the theme and the kit", async () => {
    const messages = await lint(
      'export const RING = "#ffffff";\n',
      "src/map/Probe.tsx",
    );
    expect(messages).toHaveLength(1);
  }, 60_000);
});

describe("an empty list is the kit's EmptyState", () => {
  // A screen that draws its own glyph, line and button drifts from every other
  // one. Mutation: give any screen a style named `empty` or `emptyTitle`.
  it("has no screen styled its own", () => {
    const OWN = /^\s*empty(Title)?:/m;
    const offenders = sources(SRC)
      .filter((path) => !relative(SRC, path).startsWith("ui/"))
      .filter((path) => OWN.test(readFileSync(path, "utf8")))
      .map((path) => relative(SRC, path));
    expect(offenders).toEqual([]);
  });
});

describe("a form in a sheet is left by the sheet's ×", () => {
  // shared/DESIGN.md §3: its footer holds only the submit. A Cancel button is
  // for a full-screen pick or a sub-view that backs out to its sheet.
  // Mutations: put `<Button label="Cancel" …>` or `<Button label={t`Cancel`} …>`
  // back in a `CustomFieldsEditor` or `PlaceTypesEditor` footer; the `t` form is
  // what the codemod writes, so a pattern for the bare one alone passes it.
  const MAY_CANCEL = [
    "map/PickAreaScreen.tsx",
    "map/PickPointScreen.tsx",
    "places/PlaceFilterSheet.tsx",
    "logs/LogsFilterSheet.tsx",
  ];
  it("has no Cancel button outside a pick or a sub-view", () => {
    const withCancel = sources(SRC)
      .filter((path) =>
        /label=(?:"Cancel"|\{t`Cancel`\})/.test(readFileSync(path, "utf8")),
      )
      .map((path) => relative(SRC, path));
    // A floor: a pattern that stops matching must not pass by finding nothing.
    expect(withCancel).toEqual(expect.arrayContaining(MAY_CANCEL));
    expect(withCancel.filter((file) => !MAY_CANCEL.includes(file))).toEqual([]);
  });
});

describe("space is a step of the scale", () => {
  // `spacing()` takes a `SpaceStep`, so 6dp (0.75) does not typecheck; and a
  // bare number in a space property is a lint error. Mutations: add "0.75" to
  // SPACE (the directive below is then unused and typecheck fails); drop
  // SPACING_PROPS from eslint.config.js.
  it("is the scale's steps and nothing between them", () => {
    expect(spacing(0.25)).toBe(2);
    // @ts-expect-error 6dp is not a step: inside one object take 4, between 8
    expect(spacing(0.75)).toBe(6);
  });

  it("bans a bare number or a negative in a space property", async () => {
    for (const style of [
      "{ gap: 8 }",
      "{ paddingHorizontal: 6 }",
      "{ marginLeft: -1 }",
    ]) {
      const messages = await lint(
        `export const s = ${style};\n`,
        "src/screens/Probe.tsx",
      );
      expect(messages, style).toHaveLength(1);
    }
    expect(
      await lint(
        "export const s = { gap: 0, flex: 1, width: 8 };\n",
        "src/screens/Probe.tsx",
      ),
    ).toEqual([]);
  }, 60_000);
});

describe("a text style is a role", () => {
  // `fontSize`, `fontWeight`, `lineHeight` and `fontFamily` are written in
  // `theme.ts` and nowhere else. Mutations: delete FONT_RULE from the two
  // blocks of eslint.config.js that list it; allow `src/ui/**` to write one.
  it("bans each of the four properties on a screen, alone", async () => {
    for (const style of [
      "{ fontSize: 14 }",
      "{ fontWeight: '500' }",
      "{ lineHeight: 22 }",
      "{ fontFamily: 'Inter' }",
      "{ ...r.control, fontWeight: '700' }",
    ]) {
      const messages = await lint(
        `export const s = ${style};\n`,
        "src/screens/Probe.tsx",
      );
      expect(messages, style).toHaveLength(1);
    }
  }, 60_000);

  it("bans one in the kit, in App.tsx and as an SVG text attribute", async () => {
    const style = "export const s = { fontSize: 14 };\n";
    expect(await lint(style, "src/ui/Probe.tsx")).toHaveLength(1);
    expect(await lint(style, "App.tsx")).toHaveLength(1);
    expect(
      await lint(
        "export const A = () => <SvgText fontSize={12}>x</SvgText>;\n",
        "src/screens/Probe.tsx",
      ),
    ).toHaveLength(1);
  }, 60_000);

  it("leaves a role, a font variant and theme.ts alone", async () => {
    expect(
      await lint(
        "const t = (r) => ({ ...r.control, fontVariant: ['tabular-nums'] });\n",
        "src/screens/Probe.tsx",
      ),
    ).toEqual([]);
    expect(
      await lint(
        "export const s = { fontSize: 14, fontWeight: '500' };\n",
        "src/theme.ts",
      ),
    ).toEqual([]);
  }, 60_000);

  it("keeps a map label's font and size in one file", async () => {
    // Mutation: delete MAP_LABEL_TEXT from the block for src/**.
    const layer =
      "export const l = { textFont: ['Noto Sans'], textSize: 12 };\n";
    expect(await lint(layer, "src/map/Probe.tsx")).toHaveLength(2);
    expect(await lint(layer, "src/map/mapLabelText.ts")).toEqual([]);
  }, 60_000);
});

describe("a colour tint and a control size are tokens", () => {
  // Mutations: delete the TemplateLiteral or the minHeight selector from
  // GPS_GOTCHAS in eslint.config.js.
  it("bans hex digits appended to a role", async () => {
    const messages = await lint(
      "const c = (theme) => `${theme.page}CC`;\n",
      "src/map/Probe.tsx",
    );
    expect(messages).toHaveLength(1);
  }, 60_000);

  it("bans a literal control height", async () => {
    const messages = await lint(
      "export const s = { minHeight: 44 };\n",
      "src/screens/Probe.tsx",
    );
    expect(messages).toHaveLength(1);
  }, 60_000);
});

describe("typed text is the `body` role", () => {
  // What is typed is running text at the same step as Logjam Web's, so a file
  // that draws a TextInput takes `body` for it, never a size of its own.
  // Mutation: change `...textRole.body` to `...textRole.detail` in
  // `ui/TextField.tsx`.
  it("holds for every file that draws a TextInput", () => {
    const offenders = sources(SRC)
      .filter((path) => {
        const code = readFileSync(path, "utf8");
        return (
          /<TextInput\s+\w+=/.test(code) && !code.includes("textRole.body")
        );
      })
      .map((path) => relative(SRC, path));
    expect(offenders).toEqual([]);
  });
});

describe("a notice's pressable words are a control", () => {
  // No renderer here, so the kit file is read. Mutation: drop `pressed &&`
  // (no answer to the press), `minHeight: controlSize.sm` (a 17 dp target),
  // `critical && styles.criticalText` or `numberOfLines` from the `onText`
  // branch (it stops honouring what the other branch does).
  it("answers the press, is at least a control high, and keeps the words' props", () => {
    const code = readFileSync(join(SRC, "ui/Notice.tsx"), "utf8");
    const onText = code.slice(
      code.indexOf("{onText ? ("),
      code.indexOf(") : (", code.indexOf("{onText ? (")),
    );
    expect(onText.length).toBeGreaterThan(100);
    expect(onText).toContain("pressed && styles.pressed");
    expect(onText).toContain("slopTo(controlSize.sm)");
    expect(onText).toContain("critical && styles.criticalText");
    expect(onText).toContain("numberOfLines={numberOfLines}");
    expect(code).toMatch(/textPress: \{[^}]*minHeight: controlSize\.sm/);
  });
});
