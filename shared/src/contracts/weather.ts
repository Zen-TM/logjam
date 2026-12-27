// THE WEATHER AT A SPOT: the forecast both clients show for a place on its
// page and for a point pressed on the map, behind "Show the weather here". It
// answers what a canyoner checks before going: what each of the next hours and
// days brings, and what has fallen already (a canyon drains for days). Each is
// a row of cards that scrolls sideways (`weatherRows`).
//
// Online only to fetch. Logjam GPS keeps the last forecast for each spot and
// shows it offline with its age; refreshing then says "Needs a connection"
// (shared/DESIGN.md §5). Logjam Web, at a desk, keeps none.
//
// The rows are one function both clients draw (`weatherRows`). The
// credit is CC BY 4.0's condition for Open-Meteo's data: it is always drawn.
//
// The rain that has fallen is measured where a rain gauge is near enough
// (rainGauges.ts, ADR 0050): a row per gauge, named, with Open-Meteo's
// figure only on the days the gauge has not sent yet, each marked.
import type { IconIdea } from "../icons.js";
import { RAIN_GAUGE_MAX_M, type PastRain } from "../rainGauges.js";
import { formatDistanceM } from "../trackStats.js";
import { formatWholeDistance } from "../units.js";
import { gaugeDisplayName } from "./gauges.js";
import {
  OPEN_METEO_CREDIT_URL,
  WEATHER_HOURS_SHOWN,
  WEATHER_PAST_DAYS,
  type TripWeather,
  type WeatherDay,
  type WeatherForecast,
  type WeatherHour,
} from "../weather.js";
import {
  formatRain,
  formatTemperature,
  formatTemperatureRange,
  formatWind,
} from "../units.js";
import type { ScreenContract } from "./types.js";
import { dayOfKey, formatWeekdayDay } from "../dateFormat.js";
import { plural, t } from "../i18n.js";

export const WEATHER = {
  id: "weather",
  question: t`What will the weather be here?`,
  title: t`Weather`,
  sections: [
    { key: "hours" },
    { key: "days" },
    { key: "past" },
    { key: "credit" },
  ],
  copy: {
    show: t`Show the weather here`,
    hours: t`Next ${WEATHER_HOURS_SHOWN} hours`,
    days: t`Next 7 days`,
    // Named for where its figures come from, so a measured week (a gauge's)
    // never reads as the model's guess, and the other way round.
    pastModel: t`Modelled rain, past ${WEATHER_PAST_DAYS} days`,
    // Under a gauge's day that Open-Meteo filled in.
    modelledDay: t`Model`,
    // A getter, so the distance is written in the units chosen when it is read.
    get noGaugeNear() {
      return t`No rain gauge within ${formatWholeDistance(RAIN_GAUGE_MAX_M)}, so these are Open-Meteo's.`;
    },
    // A gauge is near but sent nothing for these days (an outage, or a kept
    // forecast older than the kept gauge file).
    gaugeSilent: t`The rain gauges near here have nothing for these days, so these are Open-Meteo's.`,
    model: t`Forecast model`,
    // Says what the choice means; the models' names are `WEATHER_MODELS`.
    // Logjam GPS shows it above the chips. Logjam Web's menu heads the list
    // with `model` instead: a menu heading holds two lines, and this is more.
    modelHint: t`Best match lets Open-Meteo choose; pick a model to see its own forecast.`,
    now: t`Now`,
    earlier: t`Scroll back`,
    later: t`Scroll on`,
    loading: t`Getting the forecast…`,
    failed: t`Couldn't get the forecast.`,
    needsConnection: t`Needs a connection`,
    refresh: t`Refresh`,
    hide: t`Hide`,
    tryAgain: t`Try again`,
    // Every day the forecast held is past: a stale forecast is never shown.
    outOfDate: t`This forecast has run out.`,
    today: t`Today`,
    credit: t`Weather data by Open-Meteo.com`,
    // A figure Open-Meteo sent no value for (`WEATHER_UNKNOWN` on a card).
    unknown: t`Not known`,
    // A trip's weather (`tripWeatherView`): the day's figures, then the rain
    // that led up to it.
    tripDay: t`On the day`,
    tripBefore: t`Rain in the ${WEATHER_PAST_DAYS} days before`,
    tripModelled: t`Modelled by Open-Meteo, not measured.`,
  },
} as const satisfies ScreenContract;

export const WEATHER_CREDIT_URL = OPEN_METEO_CREDIT_URL;

export type WeatherCondition = { label: string; icon: IconIdea };

/** WMO code ranges, first match wins. */
const WEATHER_CONDITIONS: readonly [
  (code: number) => boolean,
  WeatherCondition,
][] = [
  [(c) => c === 0, { label: t`Clear`, icon: "weatherClear" }],
  [(c) => c <= 2, { label: t`Partly cloudy`, icon: "weatherPartCloud" }],
  [(c) => c === 3, { label: t`Cloudy`, icon: "weatherCloud" }],
  [(c) => c === 45 || c === 48, { label: t`Fog`, icon: "weatherFog" }],
  [(c) => c >= 51 && c <= 57, { label: t`Drizzle`, icon: "weatherDrizzle" }],
  [(c) => c >= 61 && c <= 67, { label: t`Rain`, icon: "weatherRain" }],
  [(c) => c >= 71 && c <= 77, { label: t`Snow`, icon: "weatherSnow" }],
  [(c) => c >= 80 && c <= 82, { label: t`Showers`, icon: "weatherRain" }],
  [(c) => c === 85 || c === 86, { label: t`Snow`, icon: "weatherSnow" }],
  [(c) => c >= 95, { label: t`Thunderstorms`, icon: "weatherStorm" }],
];

export function weatherCondition(code: number | null): WeatherCondition {
  if (code === null) return { label: WEATHER.copy.unknown, icon: "help" };
  return (
    WEATHER_CONDITIONS.find(([test]) => test(code))?.[1] ?? {
      label: t`Cloudy`,
      icon: "weatherCloud",
    }
  );
}

/** YYYY-MM-DD on this device's calendar. */
export function localDate(now: number): string {
  const d = new Date(now);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The days still to come, from today: a kept forecast loses its past ones. */
export function weatherDaysFrom(
  forecast: WeatherForecast,
  now: number,
): WeatherDay[] {
  const today = localDate(now);
  return forecast.days.filter((day) => day.date >= today);
}

/** Drawn where a figure is none (0 mm, 0%, no wind): the wet ones stand out. */
export const WEATHER_NONE = "–";

/** Drawn where Open-Meteo sent no figure: never the dash, which says none fell. */
export const WEATHER_UNKNOWN = "?";

/** The least rain a figure is drawn for: below it "0.0 mm" would be noise. */
const RAIN_SHOWN_MM = 0.05;

// A figure that would be written as zero in the display units ("0.00 in",
// "0 mph") is the dash instead, whichever unit that is. Test: `units.test.ts`,
// "weather facts in imperial".
const figureOrNone = (text: string): string =>
  /[1-9]/.test(text) ? text : WEATHER_NONE;

const rainText = (mm: number | null): string =>
  mm === null
    ? WEATHER_UNKNOWN
    : mm >= RAIN_SHOWN_MM
      ? figureOrNone(formatRainMm(mm))
      : WEATHER_NONE;
const chanceText = (percent: number): string =>
  percent > 0 ? `${percent}%` : WEATHER_NONE;
const windText = (kmh: number | null): string =>
  kmh === null
    ? WEATHER_UNKNOWN
    : Math.round(kmh) > 0
      ? figureOrNone(formatWind(kmh))
      : WEATHER_NONE;
const temperatureText = (celsius: number | null): string =>
  celsius === null ? WEATHER_UNKNOWN : formatTemperature(celsius);
const temperatureRangeText = (
  min: number | null,
  max: number | null,
): string =>
  min === null || max === null
    ? WEATHER_UNKNOWN
    : formatTemperatureRange(min, max);
/** A total over days of which any is not known is itself not known: summed
 *  without it, it would say less rain fell than may have. */
const rainTotalText = (mm: (number | null)[]): string =>
  mm.some((value) => value === null)
    ? WEATHER_UNKNOWN
    : formatRainMm(mm.reduce<number>((sum, value) => sum + (value ?? 0), 0));

/** Rain in the display units: `formatRain` in `units.ts`. */
export function formatRainMm(mm: number): string {
  return formatRain(mm);
}

export type WeatherDayFacts = {
  date: string;
  /** "Today", or "Mon 20". */
  day: string;
  condition: WeatherCondition;
  /** "4–17°" */
  temperature: string;
  /** "6 mm", or `WEATHER_NONE` for a dry day. */
  rain: string;
  /** "70%"; null for a day already past, which has no chance. */
  chance: string | null;
  /** "25 km/h" */
  wind: string;
};

/** "Mon 20". */
function weekdayLabel(date: string): string {
  return formatWeekdayDay(dayOfKey(date));
}

/** "Today", or "Mon 20". */
function dayLabel(date: string, now: number): string {
  return date === localDate(now) ? WEATHER.copy.today : weekdayLabel(date);
}

export function weatherDayFacts(day: WeatherDay, now: number): WeatherDayFacts {
  return {
    date: day.date,
    day: dayLabel(day.date, now),
    condition: weatherCondition(day.code),
    // Degrees alone, as an hour's card says them: a "C" wrapped onto its own
    // line in a day card with a two-digit low (weather.test.ts pins it).
    temperature: temperatureRangeText(day.tempMinC, day.tempMaxC),
    rain: rainText(day.rainMm),
    chance: day.rainChance != null ? chanceText(day.rainChance) : null,
    wind: windText(day.windMaxKmh),
  };
}

/** The next `WEATHER_HOURS_SHOWN` hours, from the one `now` falls in. */
export function weatherHoursFrom(
  forecast: WeatherForecast,
  now: number,
): WeatherHour[] {
  return forecast.hours
    .filter((hour) => hour.at + 3_600_000 > now)
    .slice(0, WEATHER_HOURS_SHOWN);
}

/** One cell of a row: the same anatomy for an hour, a day and a past day. */
export type WeatherCard = {
  key: string;
  /** "Now", "3 pm", "Today", "Mon 20". */
  label: string;
  /** The first card of the hourly and daily rows: the one the eye starts on. */
  current: boolean;
  /** Null where a figure is a rain total, which no single condition names. */
  glyph: IconIdea | null;
  glyphLabel: string;
  /** "14°" for an hour, "4–17°" for a day; null for a past day. */
  temperature: string | null;
  /** "0.4 mm"; `WEATHER_NONE` where none fell, so the wet cards stand out. */
  rain: string;
  /** 0 to 1: how much of its row's wettest card this one is. Zero is empty. */
  rainLevel: number;
  /** "70%", where the model gave one; `WEATHER_NONE` for 0. */
  chance: string | null;
  /** "25 km/h" or `WEATHER_NONE`; null for a past day. */
  wind: string | null;
  /** `WEATHER.copy.modelledDay` on a gauge's day that the model filled in:
   *  said under the figure, and its bar drawn muted. Null otherwise. */
  note: string | null;
  /** Every figure on the card, in words, for a screen reader. */
  spoken: string;
};

export type WeatherRowKey = Exclude<
  (typeof WEATHER.sections)[number]["key"],
  "credit"
>;

export type WeatherRow = {
  key: WeatherRowKey;
  title: string;
  /** "34 mm" over the row's days, for the rain row; null otherwise. */
  summary: string | null;
  /** `WEATHER.copy.modelledDay` when a day in the total is the model's, said
   *  under it like the day's own mark; null for a fully measured week. */
  summaryNote: string | null;
  /** The total in words for a screen reader when it is marked; null otherwise. */
  summarySpoken: string | null;
  cards: WeatherCard[];
  /** A line under the row, saying where its figures come from. */
  note: string | null;
};

// A row's bars are against its wettest card, but never against less than this:
// a drizzle must not fill the bar a downpour would.
const RAIN_FULL_MM: Record<WeatherRowKey, number> = {
  hours: 4,
  days: 20,
  past: 20,
};

// A bar is empty where the card's text is the dash, so a bar never draws rain
// the text says did not fall (0.1 mm reads "0.00 in"). Test: `units.test.ts`,
// "draws no bar for rain its text reads as the dash".
function rainLevels(key: WeatherRowKey, mm: (number | null)[]): number[] {
  const full = Math.max(RAIN_FULL_MM[key], ...mm.map((value) => value ?? 0));
  return mm.map((value) =>
    value === null || rainText(value) === WEATHER_NONE ? 0 : value / full,
  );
}

function hourLabel(hour: WeatherHour): string {
  const h = Number(hour.time.slice(11, 13));
  return `${h % 12 || 12} ${h < 12 ? "am" : "pm"}`;
}

/**
 * The rows both clients draw, in the order of `WEATHER.sections`: the next
 * hours, the next days, the rain that has fallen. A row with nothing left in it
 * (a kept forecast that has outlived its hours) is absent.
 *
 * The rain that has fallen is a row for each gauge in `rain` or, with none,
 * the model's row; `rain` is null where the gauge file could not be had, and
 * the model's row then says nothing of gauges.
 */
export function weatherRows(
  forecast: WeatherForecast,
  now: number,
  rain: PastRain | null = null,
): WeatherRow[] {
  const hours = weatherHoursFrom(forecast, now);
  const days = weatherDaysFrom(forecast, now);
  const hourLevels = rainLevels(
    "hours",
    hours.map((h) => h.rainMm),
  );
  const dayLevels = rainLevels(
    "days",
    days.map((d) => d.rainMm),
  );
  const rows: WeatherRow[] = [
    {
      key: "hours",
      // A kept copy read late has fewer than a day's hours left: the title says
      // how many rather than promising 24.
      title:
        hours.length < WEATHER_HOURS_SHOWN
          ? plural(hours.length, "Next # hour", "Next # hours")
          : WEATHER.copy.hours,
      summary: null,
      summaryNote: null,
      summarySpoken: null,
      note: null,
      cards: withSpoken(
        hours.map((hour, i) => {
          const condition = weatherCondition(hour.code);
          const current = i === 0 && hour.at <= now;
          // The first card of a new date says which day it is, in place of its
          // hour (spoken, it gives both).
          const date = hour.time.slice(0, 10);
          const newDay = i > 0 && date !== hours[i - 1].time.slice(0, 10);
          return {
            key: hour.time,
            label: current
              ? WEATHER.copy.now
              : newDay
                ? weekdayLabel(date)
                : hourLabel(hour),
            spokenLabel: newDay
              ? `${weekdayLabel(date)}, ${hourLabel(hour)}`
              : undefined,
            current,
            glyph: condition.icon,
            glyphLabel: condition.label,
            temperature: temperatureText(hour.tempC),
            rain: rainText(hour.rainMm),
            rainLevel: hourLevels[i],
            chance:
              hour.rainChance != null ? chanceText(hour.rainChance) : null,
            wind: windText(hour.windKmh),
            note: null,
          };
        }),
      ),
    },
    {
      key: "days",
      title: WEATHER.copy.days,
      summary: null,
      summaryNote: null,
      summarySpoken: null,
      note: null,
      cards: withSpoken(
        days.map((day, i) => {
          const facts = weatherDayFacts(day, now);
          return {
            key: facts.date,
            label: facts.day,
            current: facts.date === localDate(now),
            glyph: facts.condition.icon,
            glyphLabel: facts.condition.label,
            temperature: facts.temperature,
            rain: facts.rain,
            rainLevel: dayLevels[i],
            chance: facts.chance,
            wind: facts.wind,
            note: null,
          };
        }),
      ),
    },
    ...pastRows(forecast, now, rain),
  ];
  return rows.filter((row) => row.cards.length > 0);
}

/** One row of a past day's rain: the model's, or a gauge's with the model's
 *  figure where the gauge has none (`measured` null). */
function pastRow(
  forecast: WeatherForecast,
  now: number,
  title: string,
  measured: (number | null)[] | null,
  note: string | null,
): WeatherRow {
  const days = forecast.past.days.map((day, i) => {
    const mm = measured?.[i] ?? null;
    return { day, mm: mm ?? day.rainMm, modelled: !!measured && mm === null };
  });
  const levels = rainLevels(
    "past",
    days.map((d) => d.mm),
  );
  const summary = rainTotalText(days.map((d) => d.mm));
  const modelled = days.some((d) => d.modelled);
  return {
    key: "past",
    title,
    summary,
    summaryNote: modelled ? WEATHER.copy.modelledDay : null,
    summarySpoken: modelled ? t`${summary}, including modelled days` : null,
    note,
    cards: withSpoken(
      days.map(({ day, mm, modelled }, i) => ({
        key: day.date,
        label: dayLabel(day.date, now),
        current: false,
        glyph: null,
        glyphLabel: "",
        temperature: null,
        rain: rainText(mm),
        rainLevel: levels[i],
        chance: null,
        wind: null,
        note: modelled ? WEATHER.copy.modelledDay : null,
      })),
    ),
  };
}

function pastRows(
  forecast: WeatherForecast,
  now: number,
  rain: PastRain | null,
): WeatherRow[] {
  if (!rain?.gauges.length)
    return [
      pastRow(
        forecast,
        now,
        WEATHER.copy.pastModel,
        null,
        !rain
          ? null
          : rain.near
            ? WEATHER.copy.gaugeSilent
            : WEATHER.copy.noGaugeNear,
      ),
    ];
  return rain.gauges.map((g) =>
    pastRow(
      forecast,
      now,
      t`Rain gauge at ${gaugeDisplayName(g.gauge.name)}, ${formatDistanceM(g.distanceM)}`,
      g.mm,
      null,
    ),
  );
}

type BareCard = Omit<WeatherCard, "spoken"> & { spokenLabel?: string };

function withSpoken(cards: BareCard[]): WeatherCard[] {
  return cards.map(({ spokenLabel, ...card }) => ({
    ...card,
    spoken: [
      spokenLabel ?? card.label,
      card.glyphLabel,
      card.temperature === WEATHER_UNKNOWN
        ? t`temperature not known`
        : card.temperature,
      card.rain === WEATHER_NONE
        ? t`no rain`
        : card.rain === WEATHER_UNKNOWN
          ? t`rain not known`
          : t`rain ${card.rain}`,
      card.chance &&
        (card.chance === WEATHER_NONE
          ? t`0% chance`
          : t`${card.chance} chance`),
      card.wind &&
        (card.wind === WEATHER_NONE
          ? t`no wind`
          : card.wind === WEATHER_UNKNOWN
            ? t`wind not known`
            : t`wind ${card.wind}`),
      card.note === WEATHER.copy.modelledDay && t`modelled`,
    ]
      .filter(Boolean)
      .join(", "),
  }));
}

/** Whether a trip on `date` (YYYY-MM-DD) can have its weather: not before it happens. */
export function tripWeatherOffered(date: string, now: number): boolean {
  return date <= localDate(now);
}

export type TripWeatherView = {
  /** "On the day", or the cell's places when the trip's span more than one. */
  title: string;
  /** The day's figures, each a label over its value, in words for a screen
   *  reader too: no dash or "?" stands for one. */
  day: { label: string; value: string }[];
  /** The rain of each day before, the nearest first: neither client's rail
   *  scrolls to its end, and the nearest day matters most. */
  before: Omit<WeatherRow, "key">;
};

/**
 * A trip's weather: the day on its own, with every figure, then the rain
 * that led up to it. `names` titles it when the trip's places span more than
 * one cell; null otherwise.
 */
export function tripWeatherView(
  weather: TripWeather,
  names: string[] | null,
  now: number,
): TripWeatherView {
  const back = [...weather.past.days].reverse();
  const levels = rainLevels(
    "past",
    back.map((d) => d.rainMm),
  );
  const facts = weatherDayFacts(weather.day, now);
  const said = (text: string, none: string) =>
    text === WEATHER_UNKNOWN
      ? WEATHER.copy.unknown
      : text === WEATHER_NONE
        ? none
        : text;
  return {
    title: names ? names.join(", ") : WEATHER.copy.tripDay,
    day: [
      { label: t`Sky`, value: facts.condition.label },
      {
        label: t`Temperature`,
        value: said(facts.temperature, WEATHER.copy.unknown),
      },
      { label: t`Rain`, value: said(facts.rain, t`None`) },
      { label: t`Wind`, value: said(facts.wind, t`Calm`) },
    ],
    before: {
      title: WEATHER.copy.tripBefore,
      summary: rainTotalText(back.map((d) => d.rainMm)),
      summaryNote: null,
      summarySpoken: null,
      note: null,
      cards: withSpoken(
        back.map((day, i) => ({
          key: day.date,
          label: weekdayLabel(day.date),
          current: false,
          glyph: null,
          glyphLabel: "",
          temperature: null,
          rain: rainText(day.rainMm),
          rainLevel: levels[i],
          chance: null,
          wind: null,
          note: null,
        })),
      ),
    },
  };
}

/** "Updated 3 h ago": how old the figures on screen are. */
export function weatherAge(fetchedAt: number, now: number): string {
  const minutes = Math.floor((now - fetchedAt) / 60_000);
  if (minutes < 1) return t`Updated just now`;
  if (minutes < 60) return t`Updated ${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t`Updated ${hours} h ago`;
  const days = Math.floor(hours / 24);
  return plural(days, "Updated # day ago", "Updated # days ago");
}
