// A place's routes and "Add a way". The place page and the edit form both draw
// this, as Logjam Web's two both draw `PlaceRouteSection`.
//
// PRIVACY: nothing here logs a route name or a coordinate.
import { Text } from "react-native";
import {
  ADD_WAY,
  formatDistanceM,
  messageFromError,
  routeLengthM,
  t,
} from "@logjam/shared";

import type { MirrorRoute } from "../sync/mirrorStore";
import { updateRouteLocal } from "../sync/outbox";
import { makeStyles, muted, useHues } from "../theme";
import { Button, IconButton, Row } from "../ui";

export function PlaceRouteSlot({
  placeId,
  isOwner,
  routes,
  emptyHint,
  onShowRoute,
  onAddWay,
  onDone,
  onError,
}: {
  placeId: string;
  isOwner: boolean;
  routes: MirrorRoute[];
  emptyHint: string;
  /** Absent where leaving for the map would lose a form. */
  onShowRoute?: (route: MirrorRoute) => void;
  onAddWay: () => void;
  onDone: (message: string) => void;
  onError: (message: string) => void;
}) {
  const styles = useStyles();
  const { assetHue } = useHues();
  const drawn = routes.filter((route) => route.placeId === placeId);

  const unlink = (route: MirrorRoute) => {
    updateRouteLocal(route.id, { placeId: null })
      .then(() => onDone(t`Route unlinked.`))
      .catch((err: unknown) => {
        console.error(err);
        onError(messageFromError(err, t`Couldn't unlink that route.`));
      });
  };

  return (
    <>
      {drawn.map((route) => (
        <Row
          key={route.id}
          title={route.name}
          subtitle={t`Drawn route · ${formatDistanceM(routeLengthM(route.points))}`}
          icon="route"
          hue={assetHue.route}
          onPress={onShowRoute && (() => onShowRoute(route))}
          right={
            isOwner ? (
              <IconButton
                icon="unlink"
                accessibilityLabel={t`Unlink from this place`}
                onPress={() => unlink(route)}
              />
            ) : undefined
          }
        />
      ))}
      {drawn.length === 0 ? (
        <Text style={styles.routeEmpty}>{emptyHint}</Text>
      ) : null}
      {isOwner ? (
        <Button
          label={ADD_WAY.copy.title}
          icon="add"
          variant="outlineAccent"
          onPress={onAddWay}
        />
      ) : null}
    </>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  routeEmpty: { ...muted(theme, textRole.detail) },
}));
