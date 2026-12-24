// "Add a way" for a trip being logged: the body of a mode of the trip form,
// never a second dialog. The words are `ADD_WAY`'s and `TRIP_FORM`'s; Logjam
// GPS's `AddWaySheet` (with `forTrip`) is the same panel.
//
//   a route you drew      → its line, written out as a GPX
//   a recorded track      → a copy of its file, naming the recording
//   an imported file      → a copy of its file
//   a route file          → that file, once it parses
//
// There is no pen: drawing writes a route linked to a place, and a trip keeps
// files, not routes.
//
// PRIVACY: nothing here logs a filename, a route name or a coordinate.
import { useContext, useEffect, useRef, useState } from "react";
import {
  ADD_WAY,
  addWayFileRow,
  addWayImportSubtitle,
  addWayNoImports,
  addWayNoTracks,
  formatDistanceM,
  importFailureMessage,
  IMPORT_SENTENCES,
  isWayOnTrip,
  mediaDisplayName,
  MEDIA_SIZE_CAPS,
  ROUTE_FILE_ACCEPT,
  routeLengthM,
  routesMatching,
  routeTripFile,
  TRIP_FORM,
  type MediaItem,
  type StandaloneFile,
  t,
} from "@logjam/shared";
import { CurrentUserIdContext } from "../../CurrentUserIdContext";
import { useRoutes, useStandaloneFiles } from "../../placeUtils";
import { ErrorBanner, IconTile, ProgressBar, Row, SearchField } from "../../ui";
import { readRouteUpload } from "../media/mediaFiles";
import { afterPaint } from "../sidebar/panels/wayImport";
import {
  fetchMediaFile,
  routeGpxFile,
  tripFiles,
  type TripWayMode,
} from "./tripWayModel";
import classes from "./AddWayDialog.module.css";

/** A way the user chose: what to call it, and how to get its file. */
export type TripWay = {
  name: string;
  load: () => Promise<File>;
  /** The recording this is a copy of, so it stops offering "Log a trip". */
  sourceMediaId?: string;
};

export default function TripWayPicker({
  busy,
  error,
  onPick,
  mode,
  onMode,
  onTrip,
}: {
  /** The trip's files: a way among them is shown but not offered again. */
  onTrip: readonly MediaItem[];
  mode: TripWayMode;
  onMode: (mode: TripWayMode) => void;
  busy: boolean;
  error: string | null;
  onPick: (way: TripWay) => void;
}) {
  const currentUserId = useContext(CurrentUserIdContext);
  const fileInput = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [fileError, setFileError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const { routes } = useRoutes(true);
  const { files, loaded, error: loadError } = useStandaloneFiles(true);

  // The content of the trip's GPX files, to tell a drawn route's copy from a
  // namesake's. One that can't be fetched is matched on name and size alone.
  const [texts, setTexts] = useState<Record<string, string>>({});
  useEffect(() => {
    if (mode !== "routes") return;
    for (const item of onTrip) {
      if (item.sourceMediaId || !item.filename.endsWith(".gpx")) continue;
      void fetch(item.displayUrl)
        .then(async (response) => {
          if (!response.ok) return;
          const text = await response.text();
          setTexts((prev) => ({ ...prev, [item.id]: text }));
        })
        .catch((err: unknown) => console.error(err));
    }
  }, [mode, onTrip]);
  const copies = onTrip.map((item) => ({
    filename: item.filename,
    sizeBytes: item.fileSizeBytes,
    sourceMediaId: item.sourceMediaId,
    text: texts[item.id],
  }));

  const pickFile = async (picked: File | undefined) => {
    if (!picked) return;
    if (picked.size > MEDIA_SIZE_CAPS.track) {
      setFileError(IMPORT_SENTENCES.tooLarge);
      return;
    }
    setFileError(null);
    setReading(true);
    try {
      // Parsing blocks the page: let the progress bar draw first.
      await afterPaint();
      const { file } = await readRouteUpload(picked);
      // The name it uploads under, which a `.json` has changed.
      if (isWayOnTrip({ filename: file.name, sizeBytes: file.size }, copies)) {
        setFileError(ADD_WAY.copy.alreadyOnTrip);
        return;
      }
      onPick({ name: file.name, load: async () => file });
    } catch (err) {
      setFileError(importFailureMessage(err, ADD_WAY.copy.tripFailed));
    } finally {
      setReading(false);
    }
  };

  const fileRow = addWayFileRow("web", "trip");
  const drawn = routesMatching(
    routes.filter((route) => route.ownerId === currentUserId),
    query,
  );

  const fileList = (source: "track" | "import") => {
    const list = tripFiles(files, source);
    if (!loaded) return <p className={classes.hint}>{t`Loading…`}</p>;
    if (loadError) return <ErrorBanner message={loadError} />;
    if (list.length === 0)
      return (
        <p className={classes.hint}>
          {source === "track" ? addWayNoTracks("web") : addWayNoImports("web")}
        </p>
      );
    return list.map((file: StandaloneFile) => {
      const here = isWayOnTrip(
        source === "track"
          ? { sourceMediaId: file.id }
          : { filename: file.filename, sizeBytes: file.fileSizeBytes },
        copies,
      );
      return (
        <Row
          key={file.id}
          leading={
            <IconTile
              icon={
                here ? "success" : source === "track" ? "track" : "importedFile"
              }
              hue={`var(--hue-${source})`}
            />
          }
          title={mediaDisplayName(file)}
          subtitle={
            here
              ? ADD_WAY.copy.alreadyOnTrip
              : "distanceM" in file.metadata &&
                  file.metadata.distanceM !== undefined
                ? formatDistanceM(file.metadata.distanceM)
                : undefined
          }
          disabled={busy || reading}
          onOpen={
            here
              ? undefined
              : () =>
                  onPick({
                    name: mediaDisplayName(file),
                    load: () => fetchMediaFile(file.id, file.filename),
                    // The API takes a source only from a recording.
                    sourceMediaId: source === "track" ? file.id : undefined,
                  })
          }
        />
      );
    });
  };

  return (
    <div className={classes.body}>
      {(error ?? fileError) && <ErrorBanner message={(error ?? fileError)!} />}

      {reading && <ProgressBar label={t`Reading the file…`} />}

      {mode === "sources" ? (
        <>
          <Row
            leading={<IconTile icon="route" hue="var(--hue-route)" />}
            title={ADD_WAY.copy.routeTitle}
            subtitle={ADD_WAY.copy.routeSubtitle}
            disabled={busy || reading}
            onOpen={() => {
              setQuery("");
              onMode("routes");
            }}
          />
          <Row
            leading={<IconTile icon="track" hue="var(--hue-track)" />}
            title={ADD_WAY.copy.trackTitle}
            subtitle={ADD_WAY.copy.trackSubtitle}
            disabled={busy || reading}
            onOpen={() => onMode("tracks")}
          />
          <Row
            leading={<IconTile icon="importedFile" hue="var(--hue-import)" />}
            title={ADD_WAY.copy.importTitle}
            subtitle={addWayImportSubtitle("web")}
            disabled={busy || reading}
            onOpen={() => onMode("imports")}
          />
          <Row
            leading={<IconTile icon="upload" hue="var(--hue-import)" />}
            title={fileRow.title}
            subtitle={fileRow.subtitle}
            disabled={busy || reading}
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
      ) : null}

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
              // The GPX is written out only for a name the trip already has.
              const here =
                copies.some((copy) => copy.filename === `${route.name}.gpx`) &&
                isWayOnTrip(routeTripFile(route), copies);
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
                      ? ADD_WAY.copy.alreadyOnTrip
                      : formatDistanceM(routeLengthM(route.points))
                  }
                  disabled={busy || reading}
                  onOpen={
                    here
                      ? undefined
                      : () =>
                          onPick({
                            name: route.name,
                            load: async () => routeGpxFile(route),
                          })
                  }
                />
              );
            })
          )}
        </>
      )}

      {mode === "tracks" && (
        <>
          <p className={classes.hint}>{TRIP_FORM.copy.wayCopiedHint}</p>
          {fileList("track")}
        </>
      )}

      {mode === "imports" && (
        <>
          <p className={classes.hint}>{TRIP_FORM.copy.wayCopiedHint}</p>
          {fileList("import")}
        </>
      )}
    </div>
  );
}
