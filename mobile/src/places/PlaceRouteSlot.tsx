// A place's ways: its drawn routes, its route file, and "Add a way". The place
// page and the edit form both draw this, as Logjam Web's two both draw
// `PlaceRouteSection`.
//
// PRIVACY: nothing here logs a filename, a route name or a coordinate.
import { Text } from "react-native";
import {
  ADD_WAY,
  formatDistanceM,
  mediaDisplayName,
  messageFromError,
  placeRoutes,
  routeLengthM,
  t,
  withRouteLost,
} from "@logjam/shared";

import {
  deleteMediaLocal,
  linkStandaloneMediaLocal,
} from "../sync/mediaUpload";
import type { MirrorMedia, MirrorRoute } from "../sync/mirrorStore";
import { updateRouteLocal } from "../sync/outbox";
import { slotFileVerb } from "./routeSlot";
import { makeStyles, muted, useHues } from "../theme";
import { Button, confirm, IconButton, Row } from "../ui";

export function PlaceRouteSlot({
  placeId,
  placeName,
  isOwner,
  routes,
  attachments,
  emptyHint,
  online = true,
  onShowRoute,
  onShowFile,
  onAddWay,
  onDone,
  onError,
}: {
  placeId: string;
  placeName: string;
  isOwner: boolean;
  routes: MirrorRoute[];
  attachments: MirrorMedia[];
  emptyHint: string;
  online?: boolean;
  /** Absent where leaving for the map would lose a form. */
  onShowRoute?: (route: MirrorRoute) => void;
  onShowFile?: (file: MirrorMedia) => void;
  onAddWay: () => void;
  onDone: (message: string) => void;
  onError: (message: string) => void;
}) {
  const styles = useStyles();
  const { assetHue } = useHues();
  const { routes: drawn, file } = placeRoutes(placeId, routes, attachments);

  const unlink = (write: Promise<unknown>) => {
    write
      .then(() => onDone(t`Route unlinked.`))
      .catch((err: unknown) => {
        console.error(err);
        onError(messageFromError(err, t`Couldn't unlink that route.`));
      });
  };

  const deleteUpload = async (file: MirrorMedia) => {
    if (
      await confirm({
        confirmTitle: t`Delete this attachment?`,
        confirmBody: withRouteLost(
          t`It goes from your account and your other devices. This can't be undone.`,
          placeName,
        ),
        confirmLabel: t`Delete`,
        tone: "destructive",
      })
    )
      void deleteMediaLocal(file).catch(console.error);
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
                onPress={() =>
                  unlink(updateRouteLocal(route.id, { placeId: null }))
                }
              />
            ) : undefined
          }
        />
      ))}
      {file ? (
        <Row
          title={mediaDisplayName(file)}
          subtitle={
            file.syncState === "pendingUpload"
              ? online
                ? t`Uploading…`
                : t`Waiting`
              : undefined
          }
          icon="track"
          hue={assetHue.track}
          onPress={onShowFile && (() => onShowFile(file))}
          right={
            isOwner ? (
              // An import or a recording is the user's own file, so it comes
              // off the place and stays; a file uploaded onto the place can
              // only be deleted.
              slotFileVerb(file) === "unlink" ? (
                <IconButton
                  icon="unlink"
                  accessibilityLabel={t`Unlink from this place`}
                  onPress={() =>
                    unlink(linkStandaloneMediaLocal(file.id, null))
                  }
                />
              ) : (
                <IconButton
                  icon="delete"
                  accessibilityLabel={t`Delete the track ${mediaDisplayName(file)}`}
                  onPress={() => void deleteUpload(file)}
                />
              )
            ) : undefined
          }
        />
      ) : null}
      {!file && drawn.length === 0 ? (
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
