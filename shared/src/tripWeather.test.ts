import { afterEach, describe, expect, it, vi } from "vitest";

import {
  WEATHER,
  tripWeatherOffered,
  tripWeatherRow,
} from "./contracts/weather.js";
import {
  fetchTripWeather,
  parseTripWeather,
  tripWeatherCells,
  tripWeatherRequestUrl,
  weatherCell,
} from "./weather.js";

// Made-up places around Katoomba, a published town.
const katoomba = {
  name: "Katoomba",
  latitude: -33.71234,
  longitude: 150.31188,
  elevation: 1013.4,
};
const cell = weatherCell(katoomba, katoomba.elevation);
const date = "2026-10-18";

// A made-up answer: the 7 days before `date`, then `date`.
const answer = {
  daily: {
    time: [
      "2026-10-11",
      "2026-10-12",
      "2026-10-13",
      "2026-10-14",
      "2026-10-15",
      "2026-10-16",
      "2026-10-17",
      "2026-10-18",
    ],
    weather_code: [0, 0, 61, 63, 3, 2, 1, 80],
    temperature_2m_max: [20, 21, 15, 14, 18, 19, 22, 17.4],
    temperature_2m_min: [8, 9, 10, 9, 7, 8, 10, 6.2],
    precipitation_sum: [0, 0, 12.5, 20, 0, 0, 0, 4.2],
    wind_speed_10m_max: [10, 12, 30, 28, 15, 11, 9, 22],
  },
};

describe("tripWeatherRequestUrl", () => {
  // ADR 0038's boundary, with the date its 2026-12-10 update adds. Mutation
  // that turns it red: build the request from the place, not the cell, or add
  // any parameter beyond the cell, height, fields and dates.
  it("sends only the cell, the height and the dates", () => {
    const url = new URL(tripWeatherRequestUrl(cell, date));
    expect(url.origin + url.pathname).toBe(
      "https://archive-api.open-meteo.com/v1/archive",
    );
    expect([...url.searchParams.keys()].sort()).toEqual([
      "daily",
      "elevation",
      "end_date",
      "latitude",
      "longitude",
      "start_date",
      "timezone",
    ]);
    expect(url.searchParams.get("latitude")).toBe("-33.7");
    expect(url.searchParams.get("longitude")).toBe("150.3");
    expect(url.searchParams.get("elevation")).toBe("1010");
    expect(url.searchParams.get("start_date")).toBe("2026-10-11");
    expect(url.searchParams.get("end_date")).toBe(date);
    expect(url.search).not.toMatch(/\d\.\d{2,}/);
  });

  it("leaves the height to Open-Meteo when it isn't known", () => {
    const url = new URL(
      tripWeatherRequestUrl(weatherCell(katoomba, null), date),
    );
    expect(url.searchParams.has("elevation")).toBe(false);
  });
});

describe("tripWeatherCells", () => {
  // Mutation that turns it red: key the cells by height too, so a canyon's
  // top and bottom in one cell ask twice.
  it("asks once per cell, at its first place's height, in the trip's order", () => {
    const cells = tripWeatherCells([
      katoomba,
      { ...katoomba, name: "Below", latitude: -33.69, elevation: 600 },
      { ...katoomba, name: "Far", latitude: -34.2 },
    ]);
    expect(cells.map((c) => c.names)).toEqual([["Katoomba", "Below"], ["Far"]]);
    expect(cells[0].cell.elevationM).toBe(1010);
    expect(cells[0].cell.model).toBeUndefined();
  });
});

describe("parseTripWeather", () => {
  it("splits the days before from the day", () => {
    const weather = parseTripWeather(answer, cell, date);
    expect(weather.day).toMatchObject({
      date,
      code: 80,
      tempMaxC: 17.4,
      rainMm: 4.2,
      rainChance: null,
    });
    expect(weather.past.days.map((d) => d.rainMm)).toEqual([
      0, 0, 12.5, 20, 0, 0, 0,
    ]);
  });

  it("refuses an answer that ends on another day", () => {
    expect(() => parseTripWeather(answer, cell, "2026-10-19")).toThrow();
    expect(() => parseTripWeather({}, cell, date)).toThrow();
  });
});

describe("fetchTripWeather", () => {
  afterEach(() => vi.unstubAllGlobals());

  // Errors reach logs and crash reports. Mutation: put the URL in the message.
  it("fails without naming the cell or the date", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 503 })),
    );
    const error = await fetchTripWeather(cell, date).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toMatch(/33|150|2026/);
  });
});

describe("tripWeatherRow", () => {
  const weather = parseTripWeather(answer, cell, date);
  const now = new Date(2026, 11, 10, 9).getTime();

  // The day leads, as no rail scrolls to its current card. Mutation that
  // turns it red: draw the day last, drop it, or mark a day before it as the
  // current one.
  it("draws the day with every figure first, then the rain of each day before", () => {
    const row = tripWeatherRow(weather, null, now);
    expect(row.title).toBe(WEATHER.copy.tripRow);
    expect(row.cards.map((c) => c.key)).toEqual([
      date,
      "2026-10-17",
      "2026-10-16",
      "2026-10-15",
      "2026-10-14",
      "2026-10-13",
      "2026-10-12",
      "2026-10-11",
    ]);
    expect(row.cards.filter((c) => c.current).map((c) => c.key)).toEqual([
      date,
    ]);
    expect(row.cards[1].temperature).toBeNull();
    const day = row.cards[0];
    expect(day.temperature).toBe("6–17°");
    expect(day.wind).not.toBeNull();
    expect(row.note).toMatch(/^33\smm /);
  });

  it("names its places when the trip spans cells", () => {
    expect(tripWeatherRow(weather, ["Katoomba", "Far"], now).title).toBe(
      "Katoomba, Far",
    );
  });
});

describe("tripWeatherOffered", () => {
  it("offers a trip up to today, never one still to come", () => {
    const now = new Date(2026, 11, 10, 9).getTime();
    expect(tripWeatherOffered("2026-12-10", now)).toBe(true);
    expect(tripWeatherOffered("2026-12-11", now)).toBe(false);
  });
});
