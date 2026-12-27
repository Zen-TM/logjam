// Logjam GPS draws exactly the sections `WEATHER` and `PLACE_PAGE` name, and
// the weather verb swaps the map panel's body instead of closing it.
//
// Mutations that turn it red: add `{ key: "wind" }` to `WEATHER.sections`;
// delete `credit` from `WEATHER_SECTIONS`; draw a row's cards from anywhere but
// `weatherRows` in `WeatherView.tsx`; drop the `return` after
// `weather.refresh()` in `MapPointSheet.tsx` (the panel then closes on the press);
// drop the `canFetch` guard from `fetchCell` in `useWeather.ts`;
// move the `fetchForecast` call out of `fetchCell` in `useWeather.ts` (a fetch on
// opening); draw the model chips from anything but `WEATHER_MODELS`, or call
// `refresh` rather than `chooseModel` from them (the choice then asks nothing).
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { contractSectionKeys, PLACE_PAGE, WEATHER } from "@logjam/shared";

import { WEATHER_SECTIONS } from "./WeatherView";

vi.mock("react-native", () => ({
  Linking: {},
  Pressable: "Pressable",
  Text: "Text",
  View: "View",
}));
vi.mock("../theme", () => ({
  hitSlop: 8,
  makeStyles: () => () => ({}),
  muted: () => ({}),
  radius: {},
  spacing: (n: number) => n * 8,
  useTheme: () => ({}),
}));
vi.mock("../ui", () => ({}));

const read = (file: string) =>
  readFileSync(new URL(file, import.meta.url), "utf8");

describe("Logjam GPS draws what the weather contracts name", () => {
  it("the weather view's sections", () => {
    expect(Object.keys(WEATHER_SECTIONS).sort()).toEqual(
      WEATHER.sections.map(({ key }) => key).sort(),
    );
  });

  it("draws the rows the shared module shapes, with the shared card", () => {
    const view = read("./WeatherView.tsx");
    expect(view).toContain("weatherRows(forecast, now, weather.rain)");
    expect(view).toContain("cards={found.cards}");
    // Every gauge's row, not the first. Mutation: `rows.find` → red.
    expect(view).toContain(".filter((r) => r.key === row)");
    // Those rows share one section and part as the sections do. Mutation:
    // drop `style={styles.stack}` from the section wrapper → red.
    expect(view).toContain("<View key={key} style={styles.stack}>");
    const rail = read("../ui/ForecastRail.tsx");
    // A gauge week's total that sums a modelled day is marked like the day,
    // and read as including it. Mutation: drop `summaryNote` or
    // `summarySpoken` from either file → red.
    expect(view).toContain("summaryNote={found.summaryNote}");
    expect(view).toContain("summarySpoken={found.summarySpoken}");
    expect(rail).toContain("{summaryNote}");
    expect(rail).toContain("`${title}, ${summarySpoken}`");
    // A horizontal scroller that hands the sheet its vertical drags.
    expect(rail).toMatch(/<ScrollView\s+horizontal\s+nestedScrollEnabled/);
    // A larger font widens the cards, and the snap follows. Mutation: size
    // the cards from CARD_WIDTH alone, and "10 km/h" wraps at font 1.5.
    expect(rail).toContain(
      "forecastCardWidth(useWindowDimensions().fontScale)",
    );
    expect(rail).toContain("snapToInterval={width + GAP}");
    expect(rail).toContain("{ width }");
  });

  // ADR 0050: WaterNSW's terms ask for its notice wherever its figures are.
  // Mutation: drop `rain` from WeatherCredit, or stop WeatherView passing it the
  // gauges' credit → red.
  it("draws the rain gauges' credit beside Open-Meteo's", () => {
    const view = read("./WeatherView.tsx");
    expect(view).toContain("rainCredit(weather.rain)");
    expect(view).toContain("rainCredit: credit");
    expect(view).toContain("<WeatherCredit rain={rainCredit} />");
    const section = WEATHER_SECTIONS.credit({
      forecast: {} as never,
      rows: [],
      rainCredit: "© Made-up owner",
    }) as React.ReactElement<{ rain: string | null }>;
    const draw = section.type as (props: { rain: string | null }) => unknown;
    const drawn = JSON.stringify(draw(section.props));
    expect(drawn).toContain("© Made-up owner");
    expect(drawn).toContain(WEATHER.copy.credit);
    expect(JSON.stringify(draw({ rain: null }))).not.toContain("Made-up");
  });

  it("offers the shared models and asks on the press that chose one", () => {
    const view = read("./WeatherView.tsx");
    expect(view).toContain("WEATHER_MODELS.map");
    expect(view).toContain("onChange={weather.chooseModel}");
    // One sideways line, never a wrapped block (maintainer). Mutation: drop
    // `scroll` from the model ChipRail.
    const rail = view.slice(view.indexOf("<ChipRail"));
    expect(rail.slice(0, rail.indexOf("/>"))).toMatch(/^\s*scroll$/m);
    const hook = read("./useWeather.ts");
    expect(hook).toContain("weatherCell(point, elevationM, model)");
    expect(hook).toContain("fetchCell(weatherCell(point, elevationM, next))");
  });

  it("the place page has a weather section, drawn", () => {
    expect(contractSectionKeys(PLACE_PAGE, "gps")).toContain("weather");
    expect(read("../places/PlaceDetailScreen.tsx")).toContain(
      "weather: () => <PlaceWeatherSection",
    );
  });
});

describe("the press is what asks for the weather", () => {
  it("swaps the map panel's body and keeps the panel open", () => {
    const source = read("../map/MapPointSheet.tsx");
    expect(source).toMatch(
      /onView\("weather"\);\s*weather\.refresh\(\);\s*return;/,
    );
    expect(source).toContain('if (view === "weather") return <WeatherView');
  });

  it("checks canFetch before sending anything", () => {
    const source = read("./useWeather.ts");
    expect(source.indexOf("if (!canFetch) return;")).toBeGreaterThan(
      source.indexOf("const fetchCell"),
    );
    expect(source.indexOf("if (!canFetch) return;")).toBeLessThan(
      source.indexOf("fetchForecast("),
    );
  });

  it("fetches only inside fetchCell, which only a press calls", () => {
    const source = read("./useWeather.ts");
    expect(source.match(/fetchForecast\(/g)).toHaveLength(1);
    expect(source.indexOf("fetchForecast(")).toBeGreaterThan(
      source.indexOf("const fetchCell"),
    );
    expect(source.match(/fetchCell\(/g)).toHaveLength(2);
    expect(source.indexOf("fetchCell(cell)")).toBeGreaterThan(
      source.indexOf("const refresh"),
    );
  });

  // ADR 0038's boundary on a trip's page, whose request also carries the
  // date. Mutation that turns it red: call `load` from an effect or at render,
  // drop the `canFetch` guard from `load`, or call `fetchTripWeather` outside it.
  it("a trip's weather asks only on a press, and only online", () => {
    expect(read("../logs/TripDetailScreen.tsx")).toContain(
      "weather: () => (\n      <TripWeatherSection",
    );
    const source = read("./TripWeatherSection.tsx");
    const load = source.indexOf("const load");
    expect(load).toBeGreaterThan(0);
    expect(source.match(/fetchTripWeather\(/g)).toHaveLength(1);
    const guard = source.indexOf("if (!canFetch) return;");
    expect(guard).toBeGreaterThan(load);
    expect(guard).toBeLessThan(source.indexOf("fetchTripWeather("));
    // `load` is named only where it is made and as a press's handler.
    expect(source.match(/\bload\b/g)).toHaveLength(3);
    expect(source.match(/onPress=\{load\}/g)).toHaveLength(2);
  });
});
