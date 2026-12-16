import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// A distance, height, speed, area or rain figure is written by `units.ts` and
// nowhere else: a hand-written "${n} m" prints metres to someone who chose
// feet. This scans source for a figure followed by a unit, in a template, in
// JSX text or after a `+`, and names every one outside `units.ts`.
// There is no allow-list. A figure that must stay in one unit takes its number
// from `units.ts` too (`formatFixedMetres`), or is written as plain copy with
// no figure hole.
//
// Mutation that turns it red: write `↑ ${Math.round(gainM)} m` back in
// `profileSeries.ts` or `frontend/src/components/routes/RouteDrawPanel.tsx`,
// or `${Math.round(width)} × ${Math.round(height)} km` in
// `contracts/placesFilterSheet.ts`, or `${Math.round(elevationM)} m` back in
// `mobile/src/tracks/TrackStatsBody.tsx`, or the scale bar's `${meters} m`
// back in `mobile/src/map/scaleBarUtils.ts`, or a spoken `${label} ${n} metres`
// back in `contracts/mapMeasure.ts`, or `plural(n, "# foot", "# feet")` there.
// A unit spelled out (metres, feet, miles) counts the same as its symbol, in a
// template hole or in a `plural` message.

/** Directories scanned, from the repo root. Widening the guard adds one here. */
const SCANNED = ["shared/src", "frontend/src", "mobile/src"];
/** The one file that writes figures. */
const UNITS_MODULE = "shared/src/units.ts";
const REPO = join(dirname(fileURLToPath(import.meta.url)), "../..");

/** A unit symbol or spelled-out word. */
const UNIT_WORDS =
  "m|km|km\\/h|km²|mm|ft|mi|mph|(?:kilo|milli|centi)?(?:metre|meter)s?|inch(?:es)?|foot|feet|yards?|miles?";
/** A unit, right after a figure: whitespace (a no-break space too) or none, then not part of a longer word. */
const UNIT_AFTER = new RegExp(
  `^\\s?(?:${UNIT_WORDS})(?![\\p{L}\\p{N}_/²])`,
  "u",
);
/** A `plural` message that writes the unit itself: "# metres", "{0} # feet". */
const UNIT_IN_PLURAL = new RegExp(
  `(?:#|\\{\\d+\\})\\s?(?:${UNIT_WORDS})(?![\\p{L}\\p{N}_/²])`,
  "u",
);

function sourceFiles(dir: string): string[] {
  return (readdirSync(join(REPO, dir), { recursive: true }) as string[])
    .filter(
      (file) =>
        /\.tsx?$/.test(file) &&
        !/\.test\.tsx?$/.test(file) &&
        !/(^|[\\/])(__fixtures__|__tests__|node_modules|dist)[\\/]/.test(file),
    )
    .map((file) => `${dir}/${file}`);
}

/** Line numbers where `text` writes a figure and a unit by hand. */
function figureUnitLines(file: string, text: string): number[] {
  const tree = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const lines: number[] = [];
  const hit = (node: ts.Node) =>
    lines.push(tree.getLineAndCharacterOfPosition(node.getStart()).line + 1);
  const visit = (node: ts.Node) => {
    // `${figure} m`: the text after each hole.
    if (ts.isTemplateExpression(node))
      for (const span of node.templateSpans)
        if (UNIT_AFTER.test(span.literal.text)) hit(span);
    // `figure + " m"`.
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.PlusToken &&
      ts.isStringLiteralLike(node.right) &&
      UNIT_AFTER.test(node.right.text)
    )
      hit(node.right);
    // `plural(n, "# metre", "# metres")`: the message holds the unit.
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "plural"
    )
      for (const arg of node.arguments)
        if (ts.isStringLiteralLike(arg) && UNIT_IN_PLURAL.test(arg.text))
          hit(arg);
    // `{figure} m` in JSX text.
    if (ts.isJsxElement(node) || ts.isJsxFragment(node)) {
      const { children } = node;
      children.forEach((child, index) => {
        const next = children[index + 1];
        if (
          ts.isJsxExpression(child) &&
          next &&
          ts.isJsxText(next) &&
          UNIT_AFTER.test(next.text)
        )
          hit(child);
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return lines;
}

describe("figures and their units", () => {
  // Mutation: remove the `ts.isJsxElement` branch, or the `PlusToken` check,
  // or make `UNIT_AFTER` match nothing, or drop the `plural` call branch, or
  // take the spelled-out words out of `UNIT_WORDS` (or just `centi` or
  // `inch(?:es)?` from it), and one of these turns red.
  it("recognises each way of writing one", () => {
    const cases: [string, number][] = [
      ["const a = `${n} m`;", 1],
      ["const a = `${n} km/h`;", 1],
      ["const a = `${n} km²`;", 1],
      ["const a = `${a} × ${b} km`;", 1],
      ['const a = n + " mm";', 1],
      ["const a = <b>{n} ft</b>;", 1],
      ["const a = <>{n}m</>;", 1],
      // A unit spelled out, in a template or a plural message.
      ["const a = `${label} ${n} metres`;", 1],
      ["const a = `${n} feet`;", 1],
      ["const a = `${n} miles`;", 1],
      ["const a = `${n} centimetres`;", 1],
      ["const a = `${n} inches`;", 1],
      ["const a = `${n} inch`;", 1],
      ['const a = plural(n, "# metre", "# metres");', 2],
      ['const a = plural(n, "{0} # foot", "{0} # feet", label);', 2],
      // Not figures: a longer word, no hole, a comment.
      ["const a = `${n} min`;", 0],
      ["const a = `${n} metrics`;", 0],
      ["const a = `${n} milestones`;", 0],
      ["const a = `${n} inches_`;", 0],
      ["const a = `${n} in`;", 0],
      ['const a = plural(n, "# place", "# places");', 0],
      ['const a = plural(n, "# minute", "# minutes");', 0],
      ['const a = f(n, "# metres");', 0],
      ["const a = `A map is 100 km on a side`;", 0],
      ["// `${n} m`\nconst a = 1;", 0],
    ];
    for (const [code, expected] of cases)
      expect(figureUnitLines("case.tsx", code), code).toHaveLength(expected);
  });

  // Mutation: write `${Math.round(gainM)} m` back in `profileSeries.ts`.
  it("are written by units.ts alone", () => {
    const files = SCANNED.flatMap(sourceFiles);
    // The three trees hold about 900 source files today (181 shared, 278
    // frontend, 443 mobile): a directory this stops reaching, or a filter that
    // drops them all, cannot pass by finding none. Parsing them all takes
    // seconds, hence the timeout below. This floor is for the whole set; the
    // two below hold the frontend and mobile trees up on their own.
    expect(files.length).toBeGreaterThan(700);
    expect(files).toContain(UNITS_MODULE);
    // Dropping frontend/src or mobile/src from SCANNED turns one of these red.
    expect(
      files.filter((f) => f.startsWith("frontend/src/")).length,
    ).toBeGreaterThan(200);
    expect(
      files.filter((f) => f.startsWith("mobile/src/")).length,
    ).toBeGreaterThan(300);
    const found: string[] = [];
    for (const file of files) {
      if (file === UNITS_MODULE) continue;
      for (const line of figureUnitLines(
        file,
        readFileSync(join(REPO, file), "utf8"),
      ))
        found.push(`${file}:${line}`);
    }
    expect(
      found,
      "a figure with a unit is written by units.ts: use formatDistance, formatHeight, formatSpeed, formatArea, formatBoxSize, formatHeightRange, formatFixedMetres, formatScaleStep, or lengthInputText with lengthUnitLabel",
    ).toEqual([]);
  }, 30_000);

  // Mutation: `UNIT_AFTER` stops matching a space before the unit.
  it("still finds the figures in units.ts itself", () => {
    const text = readFileSync(join(REPO, UNITS_MODULE), "utf8");
    expect(figureUnitLines(UNITS_MODULE, text).length).toBeGreaterThan(8);
  });
});
