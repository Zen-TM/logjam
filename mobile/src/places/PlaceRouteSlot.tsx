// A place's one route slot and its way in: what is in it, and "Add a way". The
// place page and the edit form both draw this, as Logjam Web's two both draw
// `PlaceRouteSection`.
//
// PRIVACY: nothing here logs a filename, a route name or a coordinate.
import { Text } from "react-native";
import {
  ADD_WAY,
  formatDistanceM,
  mediaDisplayName,
  messageFromError,
  placeRoute,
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
  const slot = placeRoute(placeId, routes, attachments);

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
      {slot?.kind === "drawn" ? (
        <Row
          title={slot.route.name}
          subtitle={t`Drawn route · ${formatDistanceM(routeLengthM(slot.route.points))}`}
          icon="route"
          hue={assetHue.route}
          onPress={onShowRoute && (() => onShowRoute(slot.route))}
          right={
            isOwner ? (
              <IconButton
                icon="unlink"
                accessibilityLabel={t`Unlink from this place`}
                onPress={() =>
                  unlink(updateRouteLocal(slot.route.id, { placeId: null }))
                }
              />
            ) : undefined
          }
        />
      ) : slot ? (
        <Row
          title={mediaDisplayName(slot.file)}
          subtitle={
            slot.file.syncState === "pendingUpload"
              ? online
                ? t`Uploading…`
                : t`Waiting`
              : undefined
          }
          icon="track"
          hue={assetHue.track}
          onPress={onShowFile && (() => onShowFile(slot.file))}
          right={
            isOwner ? (
              // An import or a recording is the user's own file, so it comes
              // off the place and stays; a file uploaded onto the place can
              // only be deleted.
              slotFileVerb(slot.file) === "unlink" ? (
                <IconButton
                  icon="unlink"
                  accessibilityLabel={t`Unlink from this place`}
                  onPress={() =>
                    unlink(linkStandaloneMediaLocal(slot.file.id, null))
                  }
                />
              ) : (
                <IconButton
                  icon="delete"
                  accessibilityLabel={t`Delete the track ${mediaDisplayName(slot.file)}`}
                  onPress={() => void deleteUpload(slot.file)}
                />
              )
            ) : undefined
          }
        />
      ) : (
        <Text style={styles.routeEmpty}>{emptyHint}</Text>
      )}
      {isOwner ? (
        <Button
          label={slot ? ADD_WAY.copy.replaceTitle : ADD_WAY.copy.title}
          icon={slot ? "replace" : "add"}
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
