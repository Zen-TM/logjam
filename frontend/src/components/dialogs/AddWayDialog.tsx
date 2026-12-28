// "Add a way": every way of adding one to ONE place, from a place's Routes
// section, on its page and in its edit dialog. Logjam GPS's
// `AddWaySheet` is the same panel; its words are `ADD_WAY`'s.
//
//   a route you drew      → the Route row is linked (Route.placeId)
//   draw on the map       → the map's pen; the save writes the link
//   a recorded track      → the stored recording is linked as the place's way
//   an imported file      → the stored import is linked as the place's way
//   a route file          → parsed, then uploaded onto the place
//
// Each list is a sub-view of this dialog, never a second dialog; the way out
// undoes one layer. A new way may displace the place's route file, and the confirm
// comes at the moment of the write, after a file has been chosen, so backing
// out of the picker agrees to nothing.
//
// PRIVACY: nothing here logs a filename, a place name or a coordinate.
import { useRef, useState } from "react";
import {
  ADD_WAY,
  MAX_ROUTES_PER_PLACE,
  IMPORT_TO_PLACE_PROMISE,
  addWayFileRow,
  addWayImportSubtitle,
  addWayNoImports,
  addWayNoTracks,
  formatDistanceM,
  mediaDisplayName,
  routeLengthM,
  routeSlotDisplaceConfirm,
  type MediaItem,
  type StandaloneFile,
  MEDIA_SIZE_CAPS,
  wayFailureMessage,
  WayRemovalError,
  importFailureMessage,
  IMPORT_SENTENCES,
  ROUTE_FILE_ACCEPT,
  type WaySource,
  t,
} from "@logjam/shared";
import {
  linkMediaToPlace,
  updateRoute,
  uploadMedia,
  useStandaloneFiles,
  type TRoute,
} from "../../placeUtils";
import {
  Button,
  Dialog,
  ErrorBanner,
  IconTile,
  ProgressBar,
  Row,
  SearchField,
} from "../../ui";
import { useToast } from "../feedback/ToastProvider";
import { useConfirm } from "../sidebar/panels/useConfirm";
import { readRouteUpload } from "../media/mediaFiles";
import { afterPaint } from "../sidebar/panels/wayImport";
import {
  attachableFiles,
  ownAttachableRoutes,
  fillWaySlot,
  slotIncumbent,
} from "./addWayModel";
import classes from "./AddWayDialog.module.css";

/** A recording knows its length; an import only sometimes. */
function metersOf(file: StandaloneFile): number | undefined {
  return "distanceM" in file.metadata ? file.metadata.distanceM : undefined;
}

type Mode = "sources" | "routes" | "tracks" | "imports";

export default function AddWayDialog({
  open,
  placeId,
  placeName,
  routes,
  currentUserId,
  media,
  onClose,
  onFilled,
  onDrawRoute,
  drawBlockedReason,
  resolvePlaceId,
}: {
  open: boolean;
  placeId: string;
  placeName: string;
  /** Every drawn route the user can see; only their own are offered. */
  routes: TRoute[];
  currentUserId: string | null;
  /** This place's attachments: where its route file is. */
  media: MediaItem[];
  onClose: () => void;
  /** The slot changed: the page refetches its routes and media. */
  onFilled: () => void;
  /** Hand over to the map's pen; the save links the route to this place. */
  onDrawRoute: () => void;
  /** Why the pen cannot be taken up just now: the row stays, disabled, saying so. */
  drawBlockedReason?: string;
  /** A place still being added: makes it at the first write, so opening and
   *  closing this creates nothing. `placeId` is "" until then. */
  resolvePlaceId?: () => Promise<string>;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const fileInput = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<Mode>("sources");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  // Fetched only while the dialog is open: most visits to a place never add one.
  const { files, loaded, error: loadError } = useStandaloneFiles(open);

  const incumbent = slotIncumbent(placeId, media);
  const routesFull =
    routes.filter((route) => route.placeId === placeId).length >=
    MAX_ROUTES_PER_PLACE;
  const drawBlocked = routesFull ? ADD_WAY.copy.routesFull : drawBlockedReason;

  const target = async () =>
    resolvePlaceId ? await resolvePlaceId() : placeId;

  const close = () => {
    setMode("sources");
    setQuery("");
    setError(null);
    onClose();
  };

  /** Confirm what the displacement costs, write, say what happened. */
  const fill = (
    source: WaySource,
    write: (replaces?: string) => Promise<unknown>,
    done: string,
  ) => {
    const go = async () => {
      setBusy(true);
      setError(null);
      try {
        await fillWaySlot({ incumbent, source, write });
        toast.done(done);
        onFilled();
        close();
      } catch (err) {
        console.error(err);
        // The slot may have changed before the failure.
        onFilled();
        if (err instanceof WayRemovalError) {
          // The new way is in; only the old one stayed. Nothing left to retry
          // here, so leave the dialog and say so.
          toast.error(ADD_WAY.copy.removalFailed);
          close();
        } else {
          setError(wayFailureMessage(err));
        }
      } finally {
        setBusy(false);
      }
    };
    const copy = routeSlotDisplaceConfirm("web", placeName, incumbent);
    if (copy) confirm.ask({ copy, run: go });
    else void go();
  };

  // Checked before the confirm and before anything is written.
  const pickFile = async (picked: File | undefined) => {
    if (!picked) return;
    setError(null);
    if (picked.size > MEDIA_SIZE_CAPS.track) {
      setError(IMPORT_SENTENCES.tooLarge);
      return;
    }
    setBusy(true);
    setReading(true);
    let upload;
    try {
      // Parsing blocks the page: let the progress bar draw first.
      await afterPaint();
      upload = await readRouteUpload(picked);
    } catch (err) {
      setError(importFailureMessage(err, ADD_WAY.copy.failed));
      return;
    } finally {
      setBusy(false);
      setReading(false);
    }
    const { file, mediaType } = upload;
    fill(
      "file",
      async (replaces) =>
        uploadMedia({
          linkedType: "place",
          linkedId: await target(),
          file,
          mediaType,
          thumbnail: null,
          replaces,
        }),
      ADD_WAY.copy.fileDone,
    );
  };

  const fileRow = addWayFileRow("web");
  const drawn = ownAttachableRoutes(routes, currentUserId, placeId, query);
  const recordings = attachableFiles(files, "track", placeId);
  const imports = attachableFiles(files, "import", placeId);

  const title =
    mode === "routes"
      ? ADD_WAY.copy.routeTitle
      : mode === "tracks"
        ? ADD_WAY.copy.trackTitle
        : mode === "imports"
          ? ADD_WAY.copy.importTitle
          : ADD_WAY.copy.title;

  const back = () => {
    setMode("sources");
    setQuery("");
    setError(null);
  };

  const fileList = (list: StandaloneFile[], source: "track" | "import") =>
    !loaded ? (
      <p className={classes.hint}>{t`Loading…`}</p>
    ) : loadError ? (
      <ErrorBanner message={loadError} />
    ) : list.length === 0 ? (
      <p className={classes.hint}>
        {source === "track" ? addWayNoTracks("web") : addWayNoImports("web")}
      </p>
    ) : (
      list.map((file) => {
        const here = file.linkedPlaceId === placeId;
        return (
          <Row
            key={file.id}
            leading={
              <IconTile
                icon={
                  here
                    ? "success"
                    : source === "track"
                      ? "track"
                      : "importedFile"
                }
                hue={`var(--hue-${source})`}
              />
            }
            title={mediaDisplayName(file)}
            subtitle={
              here
                ? ADD_WAY.copy.alreadyHere
                : metersOf(file) !== undefined
                  ? formatDistanceM(metersOf(file)!)
                  : undefined
            }
            disabled={busy}
            onOpen={
              here
                ? undefined
                : () =>
                    fill(
                      source,
                      async (replaces) =>
                        linkMediaToPlace(file.id, await target(), replaces),
                      ADD_WAY.copy.linkedDone,
                    )
            }
          />
        );
      })
    );

  return (
    <>
      <Dialog
        open={open}
        title={title}
        onClose={mode === "sources" ? close : back}
        dismissible={!busy}
        footer={
          mode === "sources" ? (
            <Button
              onClick={close}
              disabled={busy}
              disabledReason={t`Working…`}
            >{t`Cancel`}</Button>
          ) : (
            <Button
              icon="back"
              onClick={back}
              disabled={busy}
              disabledReason={t`Working…`}
            >{t`Back`}</Button>
          )
        }
      >
        <div className={classes.body}>
          {error && <ErrorBanner message={error} />}
          {reading && <ProgressBar label={t`Reading the file…`} />}

          {mode === "sources" && (
            <>
              <Row
                leading={<IconTile icon="route" hue="var(--hue-route)" />}
                title={ADD_WAY.copy.routeTitle}
                subtitle={ADD_WAY.copy.routeSubtitle}
                disabled={busy || routesFull}
                disabledReason={
                  routesFull ? ADD_WAY.copy.routesFull : undefined
                }
                onOpen={() => setMode("routes")}
              />
              <Row
                leading={<IconTile icon="draw" hue="var(--hue-route)" />}
                title={ADD_WAY.copy.drawTitle}
                subtitle={ADD_WAY.copy.drawSubtitle}
                disabled={busy || drawBlocked !== undefined}
                disabledReason={drawBlocked}
                onOpen={() => {
                  close();
                  onDrawRoute();
                }}
              />
              <Row
                leading={<IconTile icon="track" hue="var(--hue-track)" />}
                title={ADD_WAY.copy.trackTitle}
                subtitle={ADD_WAY.copy.trackSubtitle}
                disabled={busy}
                onOpen={() => setMode("tracks")}
              />
              <Row
                leading={
                  <IconTile icon="importedFile" hue="var(--hue-import)" />
                }
                title={ADD_WAY.copy.importTitle}
                subtitle={addWayImportSubtitle("web")}
                disabled={busy}
                onOpen={() => setMode("imports")}
              />
              <Row
                leading={<IconTile icon="upload" hue="var(--hue-import)" />}
                title={fileRow.title}
                subtitle={fileRow.subtitle}
                disabled={busy}
                onOpen={() => fileInput.current?.click()}
              />
              <input
                ref={fileInput}
                type="file"
                accept={ROUTE_FILE_ACCEPT}
                className={classes.file}
                tabIndex={-1}
                aria-hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  // Reset so choosing the same file again still fires.
                  event.target.value = "";
                  void pickFile(file);
                }}
              />
            </>
          )}

          {mode === "routes" && (
            <>
              <SearchField
                label={ADD_WAY.copy.findRoute}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              {drawn.length === 0 ? (
                <p className={classes.hint}>
                  {query ? ADD_WAY.copy.noRouteMatch : ADD_WAY.copy.noRoutes}
                </p>
              ) : (
                drawn.map((route) => {
                  const here = route.placeId === placeId;
                  return (
                    <Row
                      key={route.id}
                      leading={
                        <IconTile
                          icon={here ? "success" : "route"}
                          hue="var(--hue-route)"
                        />
                      }
                      title={route.name}
                      subtitle={
                        here
                          ? ADD_WAY.copy.alreadyHere
                          : formatDistanceM(routeLengthM(route.points))
                      }
                      disabled={busy}
                      onOpen={
                        here
                          ? undefined
                          : () =>
                              fill(
                                "route",
                                async () =>
                                  updateRoute(route.id, {
                                    placeId: await target(),
                                  }),
                                ADD_WAY.copy.routeDone,
                              )
                      }
                    />
                  );
                })
              )}
            </>
          )}

          {mode === "tracks" && (
            <>
              <p className={classes.hint}>{IMPORT_TO_PLACE_PROMISE}</p>
              {fileList(recordings, "track")}
            </>
          )}

          {mode === "imports" && (
            <>
              <p className={classes.hint}>{IMPORT_TO_PLACE_PROMISE}</p>
              {fileList(imports, "import")}
            </>
          )}
        </div>
      </Dialog>
      {confirm.dialog}
    </>
  );
}
