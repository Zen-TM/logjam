// "Which place?" — ONE panel, for every kind that can be added to a place from
// its own options sheet: a route you drew, a recorded track, an
// imported file.
//
// Returns `{ header, body }` so the sheet that owns the verb renders it as a
// sub-mode and never stacks a second sheet. Sharing one panel ensures every
// source uses consistent place filtering and warnings.
//
// Reads places from the MIRROR, so it works with no signal: the link is an
// outbox op like any other edit. Only places the user OWNS are offered — the
// API refuses the rest, and offering them is a 404 waiting to happen.
//
// What varies by kind is only the promise sentence and what `attach` does.
//
// What varies by kind is only the promise sentence and what `attach` does.
import { useMemo, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import {
  messageFromError,
  SHARE_SENTENCES,
  truncationHint,
  wayFailureMessage,
  WayRefusedError,
  ADD_WAY,
  MAX_ROUTES_PER_PLACE,
  t,
} from "@logjam/shared";

import { spacing, makeStyles, useTheme, useHues, muted } from "../theme";
import { Row, TextField } from "../ui";
import { linkablePlaces } from "./linkablePlaces";
import { useMirrorPlaces, useMirrorRoutes } from "../sync/useSyncQueries";

export function usePlacePicker({
  source,
  active,
  currentPlaceId = null,
  onUnlink,
  attach,
  onDone,
  onError,
}: {
  /** Which kind is being attached — picks the promise and the write order. */
  source: "route" | "file";
  /** Whether the sub-mode is open; a closed picker forgets its search. */
  active: boolean;
  /** The place this route is already on. */
  currentPlaceId?: string | null;
  /** Offered as the first row when the route is already on a place. */
  onUnlink?: () => Promise<unknown>;
  /** Put it on this place. The caller says what happened. */
  attach: (placeId: string, placeName: string) => Promise<unknown>;
  /** Filled — leave the sub-mode. */
  onDone: () => void;
  onError: (message: string) => void;
}): { header: ReactNode; body: ReactNode } {
  const theme = useTheme();
  const { assetHue } = useHues();
  const styles = useStyles();

  const places = useMirrorPlaces();
  const routes = useMirrorRoutes();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);

  // A closed picker forgets its search: reopening on the next item must not
  // land on a list narrowed by what the last one was looking for.
  const [wasActive, setWasActive] = useState(active);
  if (active !== wasActive) {
    setWasActive(active);
    if (!active) setQuery("");
  }

  const { visible: matches, hiddenCount } = useMemo(
    () => linkablePlaces(places.data ?? [], query),
    [places.data, query],
  );
  const hint = truncationHint(matches.length, hiddenCount);

  const linkedPlace = (places.data ?? []).find(
    (place) => place.id === currentPlaceId,
  );

  const run = (job: () => Promise<unknown>, failure: string) => {
    setBusy(true);
    job()
      .catch((err: unknown) => {
        console.error(err);
        // Leave the sheet FIRST. A Toast is a plain view at the screen root and
        // renders UNDER an open sheet (a Modal), so a failure reported with the
        // picker still up is a failure the user never sees.
        onDone();
        onError(
          err instanceof WayRefusedError
            ? wayFailureMessage(err)
            : messageFromError(err, failure),
        );
      })
      .finally(() => setBusy(false));
  };

  const routesOn = (placeId: string) =>
    (routes.data ?? []).filter((route) => route.placeId === placeId).length;

  const pick = (placeId: string, placeName: string) =>
    run(async () => {
      // Offline the API's refusal would come too late. A file's routes are
      // counted where they are made (`addRoutesToPlace`).
      if (source === "route" && routesOn(placeId) >= MAX_ROUTES_PER_PLACE)
        throw new WayRefusedError(ADD_WAY.copy.routesFull);
      await attach(placeId, placeName);
      onDone();
    }, t`Couldn't link that to the place.`);

  return {
    // Pinned: the field that narrows the list must not scroll away with it.
    header: (
      <View style={styles.header}>
        <Text style={styles.hint}>
          {source === "file"
            ? SHARE_SENTENCES.fileRoutes
            : SHARE_SENTENCES.linkedRoutes}
        </Text>
        <TextField
          label={t`Find a place`}
          value={query}
          onChangeText={setQuery}
        />
      </View>
    ),
    body: (
      <View style={styles.body}>
        {linkedPlace && onUnlink ? (
          <Row
            title={t`Unlink from ${linkedPlace.name}`}
            icon="link"
            hue={theme.warning}
            disabled={busy}
            onPress={() =>
              run(() => onUnlink().then(onDone), t`Couldn't change the link.`)
            }
          />
        ) : null}

        {matches.length === 0 ? (
          <Text style={styles.hint}>
            {query
              ? t`No place of yours matches that.`
              : t`You have no places yet.`}
          </Text>
        ) : (
          matches.map((place) => {
            const here = place.id === currentPlaceId;
            const full = !here && routesOn(place.id) >= MAX_ROUTES_PER_PLACE;
            return (
              <Row
                key={place.id}
                title={place.name}
                subtitle={
                  here
                    ? ADD_WAY.copy.alreadyHere
                    : full
                      ? ADD_WAY.copy.routesFull
                      : undefined
                }
                icon={here ? "done" : "place"}
                hue={here ? theme.accent : assetHue.route}
                disabled={busy || here || full}
                onPress={() => pick(place.id, place.name)}
              />
            );
          })
        )}
        {hint ? <Text style={styles.hint}>{hint}</Text> : null}
      </View>
    ),
  };
}

const useStyles = makeStyles((theme, textRole) => ({
  header: { gap: spacing(1) },
  body: { gap: spacing(1) },
  hint: { ...muted(theme, textRole.meta) },
}));
