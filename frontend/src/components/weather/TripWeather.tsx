import { useEffect, useRef, useState } from "react";
import {
  TRIP_PAGE,
  WEATHER,
  WEATHER_CREDIT_URL,
  fetchTripWeather,
  tripWeatherCells,
  tripWeatherOffered,
  tripWeatherView,
  type TripWeather as TripWeatherFigures,
} from "@logjam/shared";
import {
  ErrorState,
  ForecastRail,
  IconTile,
  LoadingState,
  Row,
  SectionHeader,
  StatGrid,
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
 * The weather on a trip's date at its places: one row until it is pressed,
 * then, for each cell, the day's figures and the rain of the days before. Opening the trip sends nothing (`TripWeather.test.tsx`,
 * "asks nothing until pressed"), and nothing is kept (ADR 0038). Draws nothing
 * with no place, or for a trip still to come.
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
    Promise.all(
      cells.map(({ cell }) =>
        fetchTripWeather(cell, date, { signal: abort.signal }),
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
          {state.found.map(({ weather, names }, i) => {
            const view = tripWeatherView(
              weather,
              cells.length > 1 ? names : null,
              state.now,
            );
            return (
              <div key={i} className={classes.row}>
                <h4 className={classes.dayTitle}>{view.title}</h4>
                <StatGrid stats={view.day} />
                <ForecastRail
                  title={view.before.title}
                  summary={view.before.summary}
                  labels={{
                    back: `${WEATHER.copy.earlier}: ${view.before.title}`,
                    on: `${WEATHER.copy.later}: ${view.before.title}`,
                  }}
                  cards={view.before.cards}
                />
              </div>
            );
          })}
          <p className={classes.muted}>{WEATHER.copy.tripModelled}</p>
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
