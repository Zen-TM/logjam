import { useEffect, useRef, useState } from "react";
import {
  TRIP_PAGE,
  WEATHER,
  WEATHER_CREDIT_URL,
  fetchTripWeather,
  localDate,
  tripWeatherCells,
  tripWeatherOffered,
  tripWeatherRow,
  type TripWeather as TripWeatherFigures,
} from "@logjam/shared";
import {
  ErrorState,
  ForecastRail,
  IconTile,
  LoadingState,
  Row,
  SectionHeader,
} from "../../ui";
import { useOnline } from "./useWeather";
import classes from "./WeatherView.module.css";

type Place = {
  name: string;
  latitude: number;
  longitude: number;
  elevation: number | null;
};

type State =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "failed" }
  | {
      status: "ready";
      found: { weather: TripWeatherFigures; names: string[] }[];
      now: number;
    };

/**
 * The weather on a trip's date at its places (issue #1243): one row until it
 * is pressed, then a row per cell. Opening the trip sends nothing, and nothing
 * is kept (ADR 0038). A failure is only `failed`, never the error, which could
 * carry the cell. Draws nothing with no place, or for a trip still to come.
 * Key it by the trip, its date and its places.
 */
export function TripWeather({
  places,
  date,
  className,
}: {
  places: Place[];
  /** YYYY-MM-DD. */
  date: string;
  className?: string;
}) {
  const online = useOnline();
  const [state, setState] = useState<State>({ status: "idle" });
  const [opened] = useState(Date.now);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  const cells = tripWeatherCells(places);
  if (cells.length === 0 || !tripWeatherOffered(date, opened)) return null;

  const load = () => {
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    setState({ status: "loading" });
    const today = localDate(Date.now());
    Promise.all(
      cells.map(({ cell }) =>
        fetchTripWeather(cell, date, { today, signal: abort.signal }),
      ),
    ).then(
      (weathers) => {
        if (abort.signal.aborted) return;
        setState({
          status: "ready",
          found: weathers.map((weather, i) => ({
            weather,
            names: cells[i].names,
          })),
          now: Date.now(),
        });
      },
      () => {
        if (!abort.signal.aborted) setState({ status: "failed" });
      },
    );
  };

  return (
    <section className={className}>
      <SectionHeader title={TRIP_PAGE.copy.weather} />
      {state.status === "idle" ? (
        <Row
          leading={<IconTile icon="weather" hue="var(--color-accent)" />}
          title={TRIP_PAGE.copy.weatherShow}
          {...(online
            ? {}
            : { disabled: true, subtitle: WEATHER.copy.needsConnection })}
          onOpen={load}
        />
      ) : state.status === "loading" ? (
        <LoadingState label={WEATHER.copy.loading} />
      ) : state.status === "failed" ? (
        <ErrorState
          message={WEATHER.copy.failed}
          onRetry={online ? load : undefined}
        />
      ) : (
        <div className={classes.view}>
          {state.found.map(({ weather, names }) => {
            const row = tripWeatherRow(
              weather,
              cells.length > 1 ? names : null,
              state.now,
            );
            return (
              <div key={names.join()} className={classes.row}>
                <ForecastRail
                  title={row.title}
                  summary={row.summary}
                  summaryNote={row.summaryNote}
                  summarySpoken={row.summarySpoken}
                  labels={{
                    back: `${WEATHER.copy.earlier}: ${row.title}`,
                    on: `${WEATHER.copy.later}: ${row.title}`,
                  }}
                  cards={row.cards}
                />
                {row.note && <p className={classes.muted}>{row.note}</p>}
              </div>
            );
          })}
          <a
            className={classes.credit}
            href={WEATHER_CREDIT_URL}
            target="_blank"
            rel="noopener noreferrer"
          >
            {WEATHER.copy.credit}
          </a>
        </div>
      )}
    </section>
  );
}
