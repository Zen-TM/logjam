// "What's there?" — the panel a tap on the map opens.
//
// The map answers where things are. Long-press already means "something
// goes HERE" (a marker, a canyon), which is a commitment; a tap is the
// question that comes before it, and it answers the facts a canyoner
// actually wants off a map — where it is, how high it is, and how far and which
// way it is from them — with one Options row for the things they might do
// about it. The coordinates copy where they are pressed.
//
// PRIVACY (shared/DESIGN.md §13): a coordinate and a distance-from-me belong on a
// DETAIL surface, which is what this is — the user asked about this exact spot.
// The list rule is unaffected, and nothing here is logged or persisted: the
// point lives in the map screen's state until the sheet is dismissed.
import { useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import {
  MAP_POINT,
  MAP_POINT_NO_FIX_NOTE,
  WEATHER,
  mapPointFacts,
  mapPointStepBack,
  mapPointVerbs,
  type MapPointCoord,
  type MapPointView,
  type WeatherPointRead,
  weatherPointShown,
  type WeatherPointSource,
} from "@logjam/shared";

import { spacing, makeStyles, muted } from "../theme";
import { BottomSheet, Row, StatGrid, type Stat } from "../ui";
import { heightDetailAt, slopeAt } from "../offline/demLookup";
import { factStat } from "./factStat";
import { readWeatherPoint } from "../weatherMap/weatherPoint";
import { useElevationProfile } from "./useElevationProfile";
import { useWeather } from "../weather/useWeather";
import { showWeatherRow } from "../weather/weatherState";
import { WeatherView } from "../weather/WeatherView";
import type { MapHoldRun } from "./MapHoldSheet";

/** A bare lat/lng, as the map hands one back from a tap. */
export type MapPoint = MapPointCoord;

/** The viewer's own fix, when the point is it: the platform's own figures. */
export type OwnFix = {
  atMs: number;
  accuracyM: number | null;
  /** What the receiver reported; the terrain's height is asked for first. */
  altitudeM: number | null;
};

export function MapPointSheet({
  point,
  userCoord,
  land,
  fire,
  coverage,
  weatherPoint,
  onClose,
  onClosed,
  run,
  onInfo,
  savedHereOnly,
  fix,
  onTopChange,
}: {
  point: MapPoint | null;
  /** The sheet's top edge once laid out, for the map behind it. */
  onTopChange?: (top: number | null) => void;
  /** Set when the point is the viewer's own position (a press on the arrow):
   *  the same sheet, titled for the fix and adding its accuracy and age. */
  fix?: OwnFix | null;
  /** The land class drawn at the point, or null: the Land overlay off or empty there. */
  land: string | null;
  /** The latest fire at the point, or null: the Fire history overlay off or empty there. */
  fire: string | null;
  /** The carrier's predicted reception at the point, or null: the Coverage overlay off, no carrier chosen, or nothing known there. */
  coverage: string | null;
  /** What the Weather overlay is drawing, or null with it off: its value at the point is read from this. */
  weatherPoint: WeatherPointSource | null;
  /** Latest fix as [lon, lat], or null when the dot isn't running. */
  userCoord: [number, number] | null;
  onClose: () => void;
  /** After the sheet has gone: the place form cannot open over it. */
  onClosed: () => void;
  /** What each verb in Options does. Each one dismisses the sheet itself. */
  run: MapHoldRun;
  /** Transient feedback channel — the map's own toast. */
  onInfo: (message: string) => void;
  /** Not yet known to be synced: offline, a change queued, or no account. */
  savedHereOnly?: boolean;
}) {
  // Options and the weather replace the facts in place and back out one step
  // (shared/DESIGN.md §10); a new point starts on the facts.
  const [step, setStep] = useState<{
    point: MapPoint;
    view: "options" | "weather";
  } | null>(null);
  const view: MapPointView =
    point !== null && step?.point === point ? step.view : "point";
  const show = (next: MapPointView) =>
    setStep(point && next !== "point" ? { point, view: next } : null);
  // The back gesture, the scrim and the swipe undo one layer, as the arrow
  // does (shared/DESIGN.md §3); from the facts they close.
  const back = mapPointStepBack(view);
  return (
    <BottomSheet
      visible={point !== null}
      onClose={back ? () => show(back) : onClose}
      onClosed={onClosed}
      onTopChange={onTopChange}
      title={
        view === "weather"
          ? WEATHER.title
          : view === "options"
            ? MAP_POINT.copy.options
            : fix
              ? MAP_POINT.copy.fixTitle
              : MAP_POINT.title
      }
      onBack={back ? () => show(back) : undefined}
    >
      {/* Mounted only with a point, so the elevation request inside is tied to
          the sheet being open rather than firing for a stale coordinate every
          time the map re-renders. */}
      {point ? (
        <PointDetail
          // A new point starts clean: its height must not be the last one's.
          key={`${point.latitude},${point.longitude}`}
          point={point}
          land={land}
          fire={fire}
          coverage={coverage}
          weatherPoint={weatherPoint}
          userCoord={userCoord}
          run={run}
          onInfo={onInfo}
          savedHereOnly={savedHereOnly}
          fix={fix ?? null}
          view={view}
          onView={show}
        />
      ) : null}
    </BottomSheet>
  );
}

function PointDetail({
  point,
  land,
  fire,
  coverage,
  weatherPoint,
  userCoord,
  run,
  onInfo,
  savedHereOnly = false,
  fix,
  view,
  onView,
}: {
  point: MapPoint;
  land: string | null;
  fire: string | null;
  coverage: string | null;
  weatherPoint: WeatherPointSource | null;
  userCoord: [number, number] | null;
  run: MapHoldRun;
  onInfo: (message: string) => void;
  savedHereOnly?: boolean;
  fix: OwnFix | null;
  view: MapPointView;
  onView: (view: MapPointView) => void;
}) {
  const styles = useStyles();
  // The sheet is mounted per point, so this is when the fix was asked about.
  const [openedAt] = useState(() => Date.now());

  // The elevation endpoint profiles a LINE, and the shortest legal one is two
  // points (MIN_ROUTE_POINTS). A degenerate line would divide by zero in
  // densifyLine, so the second point is nudged east by ~1 m — well inside the
  // DEM's own cell size, and far enough above the 6-decimal coordinate rounding
  // to survive it. Online-only and never treated as a failure: the hook returns
  // null offline, and null here means "not known", never "sea level".
  const profilePoints = useMemo<[number, number][]>(
    () => [
      [point.longitude, point.latitude],
      [point.longitude + 0.00001, point.latitude],
    ],
    [point.latitude, point.longitude],
  );
  const { profile, loading } = useElevationProfile([profilePoints]);
  const elevationM = profile?.samples[0]?.elevationM ?? null;

  // Null until known, and null for good where only the coarse worldwide DEM
  // has heights: the figure is then simply absent, never a guess.
  const [slopeDeg, setSlopeDeg] = useState<number | null>(null);
  useEffect(() => {
    let current = true;
    // Never a failure to show, and not logged: the error could carry the point.
    slopeAt(point.longitude, point.latitude, { allowNetwork: true })
      .catch(() => null)
      .then((slope) => {
        if (current) setSlopeDeg(slope);
      });
    return () => {
      current = false;
    };
  }, [point.latitude, point.longitude]);

  // How detailed that height is, from the source that gave it. The sheet is
  // mounted per point, so an answer is never another point's.
  const sourceId =
    elevationM != null ? (profile?.demSourceIds?.[0] ?? null) : null;
  const [detail, setDetail] = useState<string | null>(null);
  useEffect(() => {
    if (!sourceId) return;
    let current = true;
    // As slope: nothing shown or logged when it cannot be had.
    heightDetailAt(sourceId, point.longitude, point.latitude, {
      allowNetwork: true,
    })
      .catch(() => null)
      .then((value) => {
        if (current) setDetail(value);
      });
    return () => {
      current = false;
    };
  }, [sourceId, point.latitude, point.longitude]);

  // The weather map's own value, for the layer and step drawn now. Never a
  // failure to show, and not logged: the error could carry the point.
  const [weatherRead, setWeatherRead] = useState<WeatherPointRead | null>(null);
  useEffect(() => {
    if (!weatherPoint) return;
    let current = true;
    readWeatherPoint(weatherPoint, point)
      .catch(() => null)
      .then((reading) => {
        if (current)
          setWeatherRead({
            latitude: point.latitude,
            longitude: point.longitude,
            layer: weatherPoint.layer,
            reading,
          });
      });
    return () => {
      current = false;
    };
  }, [weatherPoint, point]);
  const weatherMap = weatherPoint
    ? weatherPointShown(weatherRead, weatherPoint, point)
    : null;

  // The forecast's cell is fixed by the height the panel had at the press: a
  // height arriving later must not turn the view into another cell's.
  const [pressedElevation, setPressedElevation] = useState<number | null>(null);
  const weather = useWeather(
    point,
    view === "weather" ? pressedElevation : elevationM,
  );
  const showRow = showWeatherRow(weather);

  const stats: Stat[] = mapPointFacts({
    point,
    elevation:
      elevationM != null
        ? { state: "known", metres: elevationM }
        : loading
          ? { state: "checking" }
          : // The receiver's own height, labelled as that, once no terrain
            // figure is coming (offline, which is when a fix is wanted most).
            fix?.altitudeM != null
            ? { state: "receiver", metres: fix.altitudeM }
            : // Public tiles, so a guest with signal gets a height like anyone.
              { state: "unavailable" },
    // Your own position is no distance from you.
    from:
      userCoord && !fix
        ? { latitude: userCoord[1], longitude: userCoord[0] }
        : null,
    detail: sourceId ? detail : null,
    slopeDegrees: slopeDeg,
    land,
    fire,
    coverage,
    weatherMap,
    ...(fix
      ? { fix: { atMs: fix.atMs, accuracyM: fix.accuracyM, nowMs: openedAt } }
      : {}),
  }).map((fact) => factStat(fact, onInfo));

  if (view === "weather") return <WeatherView weather={weather} />;

  if (view === "options")
    return (
      <View style={styles.body}>
        {mapPointVerbs("gps", savedHereOnly, fix != null).map((verb) => (
          <Row
            key={verb.id}
            icon={verb.icon}
            title={verb.label}
            subtitle={
              verb.id === "weather"
                ? showRow.reason
                : (verb.subtitle ?? undefined)
            }
            disabled={verb.id === "weather" && showRow.disabled}
            onPress={() => {
              // The one verb that keeps the sheet: the forecast replaces the
              // options, and the press is what asks for it.
              if (verb.id === "weather") {
                setPressedElevation(elevationM);
                onView("weather");
                weather.refresh();
                return;
              }
              run[verb.id as keyof MapHoldRun](point);
            }}
          />
        ))}
      </View>
    );

  return (
    <View style={styles.body}>
      <StatGrid stats={stats} />
      {userCoord == null && !fix ? (
        <Text style={styles.note}>{MAP_POINT_NO_FIX_NOTE.gps}</Text>
      ) : null}
      <Row
        icon="overflow"
        title={MAP_POINT.copy.options}
        onPress={() => onView("options")}
      />
    </View>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  body: { gap: spacing(1) },
  note: { ...muted(theme, textRole.detail) },
}));
