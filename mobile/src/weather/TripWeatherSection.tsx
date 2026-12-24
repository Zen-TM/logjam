// The weather on a trip's date at its places: one row until it is pressed,
// then, for each cell, the day's figures and the rain of the days before.
// Opening the trip sends nothing, nor does a press while offline
// (`weatherContracts.test.ts`, "a trip's weather asks only on a press, and
// only online"), and nothing is kept, on the phone or anywhere (ADR 0038).
// Draws nothing with no place, or for a trip still to come. Key it by the
// trip, its date and its places.
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import {
  TRIP_PAGE,
  WEATHER,
  fetchTripWeather,
  tripWeatherCells,
  tripWeatherOffered,
  tripWeatherView,
  type TripWeather,
} from "@logjam/shared";

import { useConnectivity } from "../map/connectivity";
import { makeStyles, muted, spacing } from "../theme";
import { Button, ForecastRail, Row, SectionHeader, StatGrid } from "../ui";
import { WeatherCredit } from "./WeatherView";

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
      found: { weather: TripWeather; names: string[] }[];
      now: number;
    };

export function TripWeatherSection({
  places,
  date,
}: {
  places: Place[];
  /** YYYY-MM-DD. */
  date: string;
}) {
  const styles = useStyles();
  const canFetch = useConnectivity() === "online";
  const [state, setState] = useState<State>({ status: "idle" });
  const [opened] = useState(Date.now);
  const inFlight = useRef<AbortController | null>(null);
  useEffect(() => () => inFlight.current?.abort(), []);

  const cells = tripWeatherCells(places);
  if (cells.length === 0 || !tripWeatherOffered(date, opened)) return null;

  const load = () => {
    if (!canFetch) return;
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setState({ status: "loading" });
    Promise.all(
      cells.map(({ cell }) =>
        fetchTripWeather(cell, date, { signal: controller.signal }),
      ),
    ).then(
      (weathers) => {
        if (controller.signal.aborted) return;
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
        if (!controller.signal.aborted) setState({ status: "failed" });
      },
    );
  };

  return (
    <>
      <SectionHeader title={TRIP_PAGE.copy.weather} />
      {state.status === "idle" ? (
        <Row
          icon="weather"
          title={TRIP_PAGE.copy.weatherShow}
          subtitle={canFetch ? undefined : WEATHER.copy.needsConnection}
          disabled={!canFetch}
          onPress={load}
        />
      ) : state.status === "loading" ? (
        <Text style={styles.note}>{WEATHER.copy.loading}</Text>
      ) : state.status === "failed" ? (
        <View style={styles.stack}>
          <Text style={styles.note}>{WEATHER.copy.failed}</Text>
          {canFetch ? (
            <Button
              label={WEATHER.copy.tryAgain}
              variant="outlineAccent"
              compact
              onPress={load}
            />
          ) : null}
        </View>
      ) : (
        <View style={styles.stack}>
          {state.found.map(({ weather, names }, i) => {
            const view = tripWeatherView(
              weather,
              cells.length > 1 ? names : null,
              state.now,
            );
            return (
              <View key={i} style={styles.row}>
                <Text style={styles.dayTitle} accessibilityRole="header">
                  {view.title}
                </Text>
                <StatGrid stats={view.day} />
                <ForecastRail
                  title={view.before.title}
                  summary={view.before.summary}
                  cards={view.before.cards}
                />
              </View>
            );
          })}
          <Text style={styles.note}>{WEATHER.copy.tripModelled}</Text>
          <WeatherCredit rain={null} />
        </View>
      )}
    </>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  stack: { gap: spacing(1.5) },
  row: { gap: spacing(1) },
  dayTitle: { ...textRole.control, color: theme.text },
  note: { ...muted(theme, textRole.detail) },
}));
