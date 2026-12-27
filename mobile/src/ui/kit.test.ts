import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { barrelComponents, kitComponentsFor } from "@logjam/shared";

// The barrel exports EXACTLY the kit's declared components for this client
// (`KIT_COMPONENTS` in shared/src/kit.ts: `both` plus `gps`). A component is a
// PascalCase value export; a helper (`useBulkSelection`, `toDateKey`,
// `CHIP_RAIL_HEIGHT`) is not, and a type is not a value.
//
// Mutations that turn it red: export a new component from index.ts without
// declaring it; delete a declared one's export line; rename one in the barrel
// (`Hero` back to `HeroHeader`).
// Mutation: drop `style={styles.content}`, and rows stacked in a sheet touch.
describe("BottomSheet", () => {
  it("spaces what it stacks", () => {
    const sheet = readFileSync(
      new URL("./BottomSheet.tsx", import.meta.url),
      "utf8",
    );
    expect(sheet).toContain("style={styles.content}");
    expect(sheet).toMatch(/content: \{ gap: spacing\(1\) \}/);
  });
});

// Mutation: give `valueField` a `flex: 1`, and in the threshold filter's column
// the Value field collapses to no height under the next row.
describe("AttributeFilter", () => {
  it("lets the threshold's Value field keep its height", () => {
    const source = readFileSync(
      new URL("./AttributeFilter.tsx", import.meta.url),
      "utf8",
    );
    expect(source).toContain("<View style={styles.valueField}>");
    expect(source).toMatch(/\n {2}valueField: \{ maxWidth: \d+ \},/);
  });
});

// Mutation: drop `accessibilityRole="adjustable"` or the increment/decrement
// actions from `Scrubber`, and a screen reader meets a plain view it cannot
// step; drop `valueText`, and it reads no time.
describe("Scrubber", () => {
  it("is one adjustable control that reads its step in words", () => {
    const source = readFileSync(
      new URL("./Scrubber.tsx", import.meta.url),
      "utf8",
    );
    expect(source).toContain('accessibilityRole="adjustable"');
    expect(source).toContain(
      'accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}',
    );
    expect(source).toContain("accessibilityValue={{ text: valueText }}");
    expect(source).toContain("accessibilityLabel={label}");
  });
});

describe("the Logjam GPS kit barrel", () => {
  it("exports exactly the declared components", () => {
    const barrel = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
    expect(barrelComponents(barrel)).toEqual(kitComponentsFor("gps"));
  });
});

// A kit container that takes `children` and can stack more than one owns the
// gap between them (shared/DESIGN.md §10), so a screen never has to space what
// it puts inside. Mutation: delete `gap` from one style below (`ListEnd`'s
// `end`, say) and two buttons in it touch.
describe("kit containers that stack children", () => {
  const stacks: [file: string, style: string][] = [
    ["ListEnd.tsx", "end"],
    ["Field.tsx", "field"],
    ["Field.tsx", "stack"],
    ["Screen.tsx", "scrollContent"],
    ["Hero.tsx", "hero"],
    ["BottomSheet.tsx", "content"],
  ];
  it.each(stacks)("%s sets a gap on %s", (file, style) => {
    const src = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
    expect(src).toMatch(new RegExp(`\\b${style}: \\{[^}]*\\bgap:`));
  });
});

// Screen-reader roles. Mutation: drop
// `accessibilityRole="header"` from Hero's title, `radiogroup` from ChipRail,
// `choice="multi"` from ChipPicker, one of ChipRail's two radiogroups, or
// `checked` from a choice chip's state.
describe("kit screen-reader roles", () => {
  const source = (file: string) =>
    readFileSync(new URL(`./${file}`, import.meta.url), "utf8");

  it("heads a Hero by its title", () => {
    expect(source("Hero.tsx")).toMatch(
      /accessibilityRole="header"\s+style=\{styles\.title\}/,
    );
  });

  it("makes a chip rail a radio group and a picker's chips checkboxes", () => {
    // Both layouts: the wrapped group and the scrolling rail.
    expect(
      source("ChipRail.tsx").split('accessibilityRole="radiogroup"'),
    ).toHaveLength(3);
    expect(source("ChipRail.tsx")).toContain('choice="single"');
    expect(source("ChipPicker.tsx")).toContain('choice="multi"');
    expect(source("Chip.tsx")).toMatch(/"radio"[\s\S]*"checkbox"/);
    // A radio or checkbox reports `checked`, not `selected`.
    expect(source("Chip.tsx")).toContain("{ checked: active, disabled }");
  });
});

// The nudge runs from the layout callbacks as well as the selection's effect,
// which fires before layout. Mutation: drop `nudge()` from either `onLayout`,
// and a rail opened on a chip off the end stays at its start; drop either
// `accessibilityLabel={label}`, and a screen reader hears an unnamed group on
// the weather card; drop either layout's hint line, or draw the scrolling
// one inside the fades' box, and a greyed period loses its reason.
describe("ChipRail", () => {
  it("nudges from layout, and names its radiogroup", () => {
    const source = readFileSync(
      new URL("./ChipRail.tsx", import.meta.url),
      "utf8",
    );
    expect(source.match(/\bnudge\(\);/g)?.length).toBeGreaterThanOrEqual(2);
    expect(source).toContain("useEffect(nudge, [activeIndex])");
    expect(source.match(/accessibilityLabel=\{label\}/g)).toHaveLength(2);
    expect(source).toContain("{hintLine}");
    expect(source).toMatch(
      /<EdgeFade side="end" \/> : null\}\s*<\/View>\s*\{hint \? <Text style=\{hintStyles\.hint\}>/,
    );
  });
});

// Mutation: drop `lastStatIsAlone` from `StatGrid`, and a lone last stat sits
// in half the row again.
describe("StatGrid", () => {
  it("gives a lone last stat the whole row", () => {
    const source = readFileSync(
      new URL("./StatGrid.tsx", import.meta.url),
      "utf8",
    );
    expect(source).toContain("lastStatIsAlone(stats)");
    expect(source).toContain("loneLast && index === stats.length - 1");
  });

  // Mutation: key a cell by its label alone, and a stat that was the lone last
  // one while the facts arrived (Bearing, on "This point") keeps the whole row
  // after the next fact joins it: Android kept the width when only the style
  // changed.
  it("remounts a cell when its width changes", () => {
    const source = readFileSync(
      new URL("./StatGrid.tsx", import.meta.url),
      "utf8",
    );
    expect(source).toContain(
      'const key = `${stat.label}:${wide ? "wide" : "half"}`;',
    );
    expect(source.match(/key=\{key\}/g)).toHaveLength(2);
    expect(source).not.toContain("key={stat.label}");
  });
});
