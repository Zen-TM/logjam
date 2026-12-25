// One trip: "what did I do that day?" (Logjam GPS's `TripDetailScreen`).
//
// A PANEL, NOT A DIALOG (DESIGN.md). Looking at something is not a task
// with an end — you arrive at it, follow a place out of it, come back, leave
// it open beside the map — so it is a page like a place's and a way's, and the
// form that edits it is the dialog this page raises. Reading a trip in a dialog
// would put Logjam Web behind a modal and require closing the trip to open
// linked places.
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import {
  ADD_WAY,
  attributeRows,
  contractSectionKeys,
  tripDateKey,
  tripGaugeIdsByFeed,
  formatFieldValue,
  formatTripDate,
  mediaCategory,
  TRIP_PAGE,
  tripDeleteConfirm,
  tripDeleteDone,
  tripTypeLabel,
  tripTitle,
  tripVerbs,
  type MediaItem,
  type ScopedCustomFieldDef,
  type SectionKeysOn,
  type TripVerbId,
  t,
} from "@logjam/shared";
import type { LonLatBox } from "@logjam/shared";
import type { TPlace, TTripLog } from "../../../placeUtils";
import { deleteTripLog, getTripLog } from "../../../placeUtils";
import { useToast } from "../../feedback/ToastProvider";
import { messageFromError } from "../../../errors/messageFromError";
import MediaGallery from "../../media/MediaGallery";
import MediaUpload from "../../media/MediaUpload";
import TripWayPicker, { type TripWay } from "../../dialogs/TripWayPicker";
import {
  tripWayTitle,
  type TripWayMode,
  uploadTripTrack,
} from "../../dialogs/tripWayModel";
import ConfirmDialog from "../../dialogs/ConfirmDialog";
import { NoteBody } from "../../plans/WriteUpBody";
import TripLogDialog from "../../dialogs/TripLogDialog";
import { TripGaugeReading } from "../../gauges/TripGaugeReading";
import { TripWeather } from "../../weather/TripWeather";
import { tripTypeLook } from "./tripTypeIcon";
import {
  Button,
  Dialog,
  EmptyState,
  Hero,
  IconButton,
  IconTile,
  Menu,
  Row,
  SectionHeader,
  StatusPill,
  type MenuEntry,
} from "../../../ui";
import { useRouteFile } from "../showOnMap";
import classes from "./TripDetailPanel.module.css";

function TripDetailPanel({
  tripLog,
  places,
  customFieldDefs,
  onCustomFieldDefsChange,
  existingTripTypes,
  onBack,
  backLabel = t`Back to Trips`,
  onOpenPlace,
  onRefetchTripLogs,
  onRefetchPlaces,
  onQuotaChanged,
  onPickCoords,
  pickingCoords,
  mapView,
  onAfterDelete,
  canManageMedia = true,
}: {
  tripLog: TTripLog | undefined;
  places: TPlace[];
  customFieldDefs: ScopedCustomFieldDef[];
  onCustomFieldDefsChange: (defs: ScopedCustomFieldDef[]) => void;
  existingTripTypes: string[];
  /** Back to the logbook this trip belongs to — the same call a place's page
   *  and a way's page make, whichever surface opened it. */
  onBack: () => void;
  /** What the arrow says when the page was opened from elsewhere: "Back to <where>". */
  backLabel?: string;
  onOpenPlace: (placeId: string) => void;
  onRefetchTripLogs: (saved?: TTripLog) => void;
  onRefetchPlaces: () => void;
  onQuotaChanged: () => void;
  onPickCoords: (onPicked: (lat: number, lng: number) => void) => void;
  pickingCoords: boolean;
  /** What the map shows now, where a short grid reference in the trip form's
   *  new place reads (`PositionField`). */
  mapView?: LonLatBox | null;
  /** Leave the (now-empty) page after a delete rather than dead-ending. */
  onAfterDelete: () => void;
  canManageMedia?: boolean;
}) {
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [media, setMedia] = useState<MediaItem[]>([]);
  const [mediaLoading, setMediaLoading] = useState(false);
  const toast = useToast();
  const routeFile = useRouteFile();

  // The trip's media, with fresh presigned URLs: the row this page was opened
  // from comes from a list that does not carry any.
  // Another trip empties the last one's files and shows its own loading, during
  // render; the effect fetches.
  const tripLogId = tripLog?.id ?? null;
  const [mediaFor, setMediaFor] = useState<string | null>(null);
  if (tripLogId !== mediaFor) {
    setMediaFor(tripLogId);
    setMedia([]);
    if (tripLogId !== null) setMediaLoading(true);
  }
  // The trip on screen now: an answer or an upload for one already left must
  // not land on the next.
  const shownRef = useRef(tripLogId);
  function loadMedia(id: string) {
    getTripLog(id)
      .then((full) => {
        if (shownRef.current === id) setMedia(full.media ?? []);
      })
      .catch((err) => {
        console.error(err);
        toast.error(messageFromError(err, t`Couldn't load trip files.`));
      })
      .finally(() => {
        if (shownRef.current === id) setMediaLoading(false);
      });
  }
  useEffect(() => {
    shownRef.current = tripLogId;
    if (tripLogId) loadMedia(tripLogId);
  }, [tripLogId]); // eslint-disable-line react-hooks/exhaustive-deps

  // A file landed on a trip: the page, the quota and the lists that mark the
  // trip or the recording it copies.
  function handleMediaAdded(item: MediaItem, id: string) {
    if (shownRef.current === id) setMedia((prev) => [...prev, item]);
    onRefetchTripLogs();
    onQuotaChanged();
  }

  // A route deleted here or in the form leaves the map with it.
  useEffect(() => {
    if (tripLogId && !mediaLoading)
      routeFile?.keepOnly(
        tripLogId,
        media.map((m) => m.id),
      );
  }, [tripLogId, mediaLoading, media]); // eslint-disable-line react-hooks/exhaustive-deps

  const [addingWay, setAddingWay] = useState(false);
  const [wayBusy, setWayBusy] = useState(false);
  const [wayError, setWayError] = useState<string | null>(null);
  const [wayMode, setWayMode] = useState<TripWayMode>("sources");
  async function addWay(id: string, way: TripWay) {
    setWayBusy(true);
    setWayError(null);
    try {
      const item = await uploadTripTrack(
        id,
        await way.load(),
        way.sourceMediaId,
      );
      handleMediaAdded(item, id);
      setAddingWay(false);
    } catch (err) {
      console.error(err);
      setWayError(messageFromError(err, ADD_WAY.copy.tripFailed));
    } finally {
      setWayBusy(false);
    }
  }

  function handleMediaDeleted(id: string) {
    setMedia((prev) => prev.filter((m) => m.id !== id));
    onQuotaChanged();
  }

  async function handleDelete() {
    if (!tripLog) return;
    setDeleting(true);
    try {
      await deleteTripLog(tripLog.id);
      setConfirmingDelete(false);
      onRefetchTripLogs();
      onQuotaChanged();
      toast.done(tripDeleteDone(1));
      onAfterDelete();
    } catch (err) {
      console.error(err);
      toast.error(
        messageFromError(err, t`Couldn't delete this trip. Try again.`),
      );
    } finally {
      setDeleting(false);
    }
  }

  if (!tripLog) {
    return (
      <div className={classes.root}>
        <Hero title={t`Trip`} onBack={onBack} backLabel={backLabel} />
        <div className={classes.body}>
          <EmptyState
            icon="edit"
            title={t`No trip selected`}
            body={t`Pick one from Trips, or from the place it visited.`}
          />
        </div>
      </div>
    );
  }

  const trip = tripLog;
  const photoCount = media.filter(
    (item) => mediaCategory(item.mediaType) !== "track",
  ).length;
  const trackCount = media.length - photoCount;
  const attributes = attributeRows(customFieldDefs, trip.customFields);
  const title = tripTitle(trip);
  const linkedPlaces = trip.places.flatMap(
    (p) => places.find((x) => x.id === p.id) ?? [],
  );
  const gaugeFeeds = tripGaugeIdsByFeed(linkedPlaces);
  const tripDate = tripDateKey(trip.date);

  // A VERB is in the ⋯ (DESIGN.md), and which verbs, in what order and
  // under what words is `TRIP_VERBS`, the declaration the logbook's rows and
  // Logjam GPS draw from too. Edit raises the form this page is the read of.
  const verbRunners: Record<TripVerbId, () => void> = {
    open: () => {}, // A row's verb; this page is what it opens.
    edit: () => setEditing(true),
    delete: () => setConfirmingDelete(true),
  };
  const entries: MenuEntry[] = tripVerbs("page").flatMap((verb) => {
    const item: MenuEntry = {
      id: verb.id,
      label: verb.label,
      icon: verb.icon,
      ...(verb.danger ? { danger: true } : {}),
      disabled: deleting,
      onSelect: verbRunners[verb.id],
    };
    return verb.separated
      ? [{ id: `${verb.id}-sep`, separator: true }, item]
      : [item];
  });
  const copy = TRIP_PAGE.copy;
  const deleteCopy = tripDeleteConfirm({ title });

  // Exhaustive by type: a section the contract names and this page does not
  // draw, or the reverse, fails `tsc` (`TRIP_PAGE`, shared/src/contracts).
  const sections: Record<
    SectionKeysOn<typeof TRIP_PAGE, "web">,
    () => ReactNode
  > = {
    hero: () => (
      <div className={classes.summary}>
        <p className={classes.date}>{formatTripDate(trip.date)}</p>
        <div className={classes.pills}>
          {trip.types.length > 0 ? (
            trip.types.map((type) => (
              <StatusPill
                key={type}
                label={tripTypeLabel(type)}
                icon={tripTypeLook(type).icon}
              />
            ))
          ) : (
            <StatusPill
              label={copy.noType}
              tone="muted"
              icon={tripTypeLook(null).icon}
            />
          )}
        </div>
      </div>
    ),

    places: () => (
      <section className={classes.section}>
        <SectionHeader
          title={copy.places}
          count={trip.places.length || undefined}
        />
        {trip.places.length === 0 ? (
          <p className={classes.muted}>{copy.placesEmpty}</p>
        ) : (
          trip.places.map((place) => (
            <Row
              key={place.id}
              title={place.name}
              leading={<IconTile icon="place" hue="var(--color-accent)" />}
              onOpen={() => onOpenPlace(place.id)}
            />
          ))
        )}
      </section>
    ),

    // One reading per feed the trip's gauges are in, each with its own credit.
    gauge: () => (
      <>
        {gaugeFeeds.map(({ feed, gaugeIds }) => (
          <TripGaugeReading
            key={feed}
            className={classes.section}
            title={copy.gauge}
            feed={feed}
            gaugeIds={gaugeIds}
            dates={[trip.date]}
            when="trip"
          />
        ))}
      </>
    ),

    weather: () => (
      <TripWeather
        key={`${trip.id}:${tripDate}:${linkedPlaces.map((p) => `${p.latitude},${p.longitude},${p.elevation ?? ""}`).join(";")}`}
        className={classes.section}
        places={linkedPlaces}
        date={tripDate}
      />
    ),

    photos: () => (
      <section className={classes.section}>
        <SectionHeader title={copy.photos} count={photoCount || undefined} />
        {mediaLoading ? (
          <p className={classes.muted} role="status">{t`Loading files…`}</p>
        ) : (
          <MediaGallery
            media={media}
            variant="visual"
            canDelete={canManageMedia}
            onDeleted={handleMediaDeleted}
            emptyText={copy.photosEmpty}
          />
        )}
        {canManageMedia && (
          <MediaUpload
            key={trip.id}
            category="visual"
            linkedType="tripLog"
            linkedId={trip.id}
            onUploaded={(item) => handleMediaAdded(item, trip.id)}
          />
        )}
      </section>
    ),

    routes: () => (
      <section className={classes.section}>
        <SectionHeader title={copy.routes} count={trackCount || undefined} />
        {!mediaLoading && (
          <MediaGallery
            media={media}
            variant="tracks"
            onShowTrack={
              routeFile ? (file) => routeFile.draw(trip.id, file) : undefined
            }
            canDelete={canManageMedia}
            onDeleted={handleMediaDeleted}
            emptyText={copy.routesEmpty}
          />
        )}
        {canManageMedia && (
          <div>
            <Button
              compact
              icon="add"
              onClick={() => {
                setWayError(null);
                setWayMode("sources");
                setAddingWay(true);
              }}
            >
              {ADD_WAY.copy.title}
            </Button>
          </div>
        )}
      </section>
    ),

    notes: () => (
      <section className={classes.section}>
        <SectionHeader title={copy.notes} />
        {trip.notes ? (
          <NoteBody notes={trip.notes} />
        ) : (
          <p className={classes.muted}>{copy.notesEmpty}</p>
        )}
      </section>
    ),

    attributes: () =>
      attributes.length > 0 ? (
        <section className={classes.section}>
          <SectionHeader title={copy.attributes} />
          <dl className={classes.attributes}>
            {attributes.map(([key, label, value, type]) => (
              <div key={key} className={classes.attribute}>
                <dt>{label}</dt>
                <dd>{formatFieldValue(value, type)}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null,
  };

  return (
    <>
      <div className={classes.root}>
        <Hero
          title={title}
          onBack={onBack}
          backLabel={backLabel}
          actions={
            <>
              <Menu
                label={t`Actions for ${title}`}
                title={title}
                placement="bottom-end"
                entries={entries}
                trigger={(props) => (
                  <IconButton
                    {...props}
                    icon="overflow"
                    label={t`Actions for ${title}`}
                  />
                )}
              />
            </>
          }
        />

        <div className={classes.body}>
          {contractSectionKeys(TRIP_PAGE, "web").map((key) => (
            <Fragment key={key}>{sections[key]()}</Fragment>
          ))}
        </div>
      </div>

      {/* Mounted while editing and hidden (not unmounted) while a coordinate
          is picked on the map, so the form survives the trip there and back. */}
      {editing && (
        <TripLogDialog
          open={!pickingCoords}
          onClose={() => {
            setEditing(false);
            // The form adds and removes files at once, saved or not.
            setMediaLoading(true);
            loadMedia(trip.id);
          }}
          onSaved={(saved) => {
            setEditing(false);
            onRefetchTripLogs(saved);
          }}
          places={places}
          tripLog={trip}
          customFieldDefs={customFieldDefs}
          onCustomFieldDefsChange={onCustomFieldDefsChange}
          existingTripTypes={existingTripTypes}
          onPickCoords={onPickCoords}
          onPlaceCreated={onRefetchPlaces}
          mapView={mapView}
        />
      )}

      <Dialog
        open={addingWay}
        title={tripWayTitle(wayMode)}
        dismissible={!wayBusy}
        onClose={
          wayMode === "sources"
            ? () => setAddingWay(false)
            : () => setWayMode("sources")
        }
        footer={
          wayMode === "sources" ? (
            <Button
              onClick={() => setAddingWay(false)}
              disabled={wayBusy}
              disabledReason={t`Adding…`}
            >{t`Cancel`}</Button>
          ) : (
            <Button
              icon="back"
              onClick={() => setWayMode("sources")}
              disabled={wayBusy}
              disabledReason={t`Adding…`}
            >{t`Back`}</Button>
          )
        }
      >
        {/* Mounted only while open: it fetches the user's ways, and starts
            back at its sources each time. */}
        {addingWay && (
          <TripWayPicker
            mode={wayMode}
            onMode={setWayMode}
            // Nothing is pickable while the trip's files load. Guard:
            // TripDetailPanel.render.test.tsx.
            busy={wayBusy || mediaLoading}
            error={wayError}
            onTrip={media}
            onPick={(way) => void addWay(trip.id, way)}
          />
        )}
      </Dialog>

      <ConfirmDialog
        open={confirmingDelete}
        copy={{ ...deleteCopy, confirmLabel: t`Delete`, tone: "destructive" }}
        busy={deleting}
        onConfirm={() => void handleDelete()}
        onClose={() => setConfirmingDelete(false)}
      />
    </>
  );
}

export default TripDetailPanel;
