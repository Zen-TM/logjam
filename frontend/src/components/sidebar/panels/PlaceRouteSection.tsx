// One place's Route section: the way in the slot, and "Add a way". The place
// page and the edit dialog both render this, so a way is added the same way
// from either.
import {
  ADD_WAY,
  PLACE_PAGE,
  formatDistanceM,
  mediaDisplayName,
  placeRoute,
  placeSectionTitle,
  recordedFileLabel,
  routeLengthM,
  t,
  type MediaItem,
} from "@logjam/shared";
import { triggerDownload } from "../../../download";
import { messageFromError } from "../../../errors/messageFromError";
import {
  linkMediaToPlace,
  updateRoute,
  type TPlace,
  type TRoute,
} from "../../../placeUtils";
import { Button, IconButton, IconTile, Row, SectionHeader } from "../../../ui";
import { useToast } from "../../feedback/ToastProvider";
import { boundsOfPoints } from "./waysModel";
import classes from "./PlaceDetailPanel.module.css";

// One route per place (the API enforces it). A file's row draws it where the map
// can be seen, and is a real link (middle-click, save as) in a form. It wears the
// glyph and hue a track wears on Ways.
export default function PlaceRouteSection({
  place,
  owned,
  shared,
  routes,
  media,
  onFocusBounds,
  onShowFile,
  onOpenRoute,
  onRoutesChanged,
  onReloadMedia,
  onDeleteFile,
  onAddWay,
  addBlockedReason,
  leaveBlockedReason,
}: {
  place: Pick<TPlace, "id" | "name">;
  owned: boolean;
  shared: boolean;
  /** Every drawn route the user can see; one may fill this place's slot. */
  routes: TRoute[];
  /** This place's attachments: a track file may fill the slot. */
  media: MediaItem[];
  /** Absent where there is no map to show it on: the row is not pressable. */
  onFocusBounds?: (bounds: [number, number, number, number]) => void;
  /** Draws the file on the map: a press on its row does this. Absent where the
   *  map can't be seen (a form), and the row is then a link to the file. */
  onShowFile?: (file: MediaItem) => void;
  onOpenRoute: (route: TRoute) => void;
  onRoutesChanged: () => void;
  onReloadMedia: () => void;
  onDeleteFile: (file: MediaItem) => void;
  /** Open the Add a way dialog, which its owner draws: a modal is not nested. */
  onAddWay: () => void;
  /** Why a way can't be added just now: the button stays, saying so. */
  addBlockedReason?: string;
  /** Why Open way cannot take the user away from where this is shown just
   *  now: it replaces the page, and a form over it goes too. */
  leaveBlockedReason?: string;
}) {
  const toast = useToast();
  const slot = placeRoute(place.id, routes, media);
  const track = slot?.kind === "file" ? slot.file : null;
  const drawnRoute = slot?.kind === "drawn" ? slot.route : null;

  return (
    <section className={classes.section}>
      <SectionHeader
        title={placeSectionTitle("route", PLACE_PAGE.copy.route, {
          owned,
          shared,
          filled: Boolean(track || drawnRoute),
        })}
      />
      {drawnRoute ? (
        <Row
          leading={<IconTile icon="route" hue="var(--hue-route)" />}
          title={drawnRoute.name}
          subtitle={t`Drawn route · ${formatDistanceM(routeLengthM(drawnRoute.points))}`}
          onOpen={
            onFocusBounds &&
            (() => {
              const bounds = boundsOfPoints(drawnRoute.points);
              if (bounds) onFocusBounds(bounds);
            })
          }
          trailing={
            <>
              <IconButton
                icon="forward"
                label={t`Open way`}
                onClick={() => onOpenRoute(drawnRoute)}
                {...(leaveBlockedReason
                  ? { disabled: true, disabledReason: leaveBlockedReason }
                  : { disabled: false })}
              />
              {owned && (
                <IconButton
                  icon="unlink"
                  label={t`Unlink from this place`}
                  onClick={() => {
                    updateRoute(drawnRoute.id, { placeId: null })
                      .then(() => {
                        onRoutesChanged();
                        toast.done(t`Route unlinked.`);
                      })
                      .catch((err: unknown) =>
                        toast.error(
                          messageFromError(err, t`Couldn't unlink that route.`),
                        ),
                      );
                  }}
                />
              )}
            </>
          }
        />
      ) : track ? (
        <Row
          leading={<IconTile icon="track" hue="var(--hue-track)" />}
          title={mediaDisplayName(track)}
          subtitle={[
            recordedFileLabel(track),
            !onShowFile && t`Click to download`,
          ]
            .filter(Boolean)
            .join(" · ")}
          {...(onShowFile
            ? { onOpen: () => onShowFile(track) }
            : { href: track.displayUrl, download: track.filename })}
          trailing={
            <>
              {onShowFile && (
                <IconButton
                  icon="download"
                  label={t`Download`}
                  onClick={() =>
                    triggerDownload(track.displayUrl, track.filename)
                  }
                />
              )}
              {/* An import or a recording is the user's own file, so it comes
                  off the place and stays; only a file uploaded here has no life
                  apart from the place and can only be deleted. */}
              {owned &&
                (track.origin !== null ? (
                  <IconButton
                    icon="unlink"
                    label={t`Unlink from this place`}
                    onClick={() => {
                      linkMediaToPlace(track.id, null)
                        .then(() => {
                          onReloadMedia();
                          toast.done(t`Route unlinked.`);
                        })
                        .catch((err: unknown) =>
                          toast.error(
                            messageFromError(
                              err,
                              t`Couldn't unlink that route.`,
                            ),
                          ),
                        );
                    }}
                  />
                ) : (
                  <IconButton
                    icon="delete"
                    label={t`Delete the track ${mediaDisplayName(track)}`}
                    tone="danger"
                    onClick={() => onDeleteFile(track)}
                  />
                ))}
            </>
          }
        />
      ) : (
        <p className={classes.muted}>{PLACE_PAGE.copy.routeEmpty}</p>
      )}
      {owned && (
        <div>
          <Button
            compact
            icon={drawnRoute || track ? "replace" : "add"}
            onClick={onAddWay}
            {...(addBlockedReason
              ? { disabled: true, disabledReason: addBlockedReason }
              : { disabled: false })}
          >
            {drawnRoute || track
              ? ADD_WAY.copy.replaceTitle
              : ADD_WAY.copy.title}
          </Button>
        </div>
      )}
    </section>
  );
}
