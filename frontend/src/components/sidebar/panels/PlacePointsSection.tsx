// A place's points: the list on its page, and the form a point is added and
// edited in. Without `editing` it is read only (a friend's place, a plan's).
// Every write sends the whole list (ADR 0059), built from the freshest one held.
import { useEffect, useRef, useState } from "react";
import {
  abandonConfirm,
  MAX_PLACE_POINTS,
  movePoint,
  parsePlacePoints,
  PLACE_PAGE,
  PLACE_POINT_NAME_MAX,
  PLACE_POINT_NOTE_MAX,
  PLACE_POINTS_COPY as copy,
  placePointVerbs,
  pointBox,
  positionText,
  readPosition,
  withoutPoints,
  withPoint,
  PLACE_FORM,
  t,
  type LonLatBox,
  type PlacePoint,
} from "@logjam/shared";
import { messageFromError } from "../../../errors/messageFromError";
import { getPlaceDetail, updatePlace } from "../../../placeUtils";
import {
  Button,
  Dialog,
  ErrorBanner,
  IconButton,
  IconTile,
  Menu,
  PositionField,
  Row,
  RowList,
  SectionHeader,
  TextArea,
  TextField,
} from "../../../ui";
import { useToast } from "../../feedback/ToastProvider";
import classes from "./PlaceDetailPanel.module.css";

export type PointEditing = {
  /** A write landed: the places must be read again. */
  onSaved: () => void;
  onPickCoords: (onPicked: (lat: number, lng: number) => void) => void;
  pickingCoords: boolean;
  onCancelPickCoords: () => void;
  /** Where a short grid reference reads for a new point. */
  mapView: LonLatBox | null;
};

export default function PlacePointsSection({
  place,
  title,
  hue,
  onShow,
  focusId,
  onFocused,
  editing,
}: {
  place: { id: string; points?: PlacePoint[] };
  title?: string;
  /** The place's type colour, as its points are drawn on the map. */
  hue: string;
  /** Centres the map on a point. Absent, a row is not pressable. */
  onShow?: (point: PlacePoint) => void;
  /** A point pressed on the map: its row is scrolled to and lit. */
  focusId?: string | null;
  onFocused?: () => void;
  editing?: PointEditing;
}) {
  const toast = useToast();
  // What a write returned, until the places are read again.
  const [written, setWritten] = useState<{
    from: object;
    points: PlacePoint[];
  } | null>(null);
  const points =
    written?.from === place ? written.points : (place.points ?? []);
  const [saving, setSaving] = useState(false);
  /** The point in the form: null adds one, undefined is no form. */
  const [form, setForm] = useState<PlacePoint | null | undefined>(undefined);
  const [lit, setLit] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // The places may be read again while a write is in flight, so its answer is
  // held against the place as it is when the answer lands.
  const placeRef = useRef(place);
  useEffect(() => {
    placeRef.current = place;
  }, [place]);

  if (focusId && focusId !== lit) setLit(focusId);
  useEffect(() => {
    if (!focusId) return;
    const row = listRef.current?.querySelector<HTMLElement>(
      `[data-point-id="${focusId}"]`,
    );
    row?.scrollIntoView?.({ block: "center" });
    row?.querySelector<HTMLElement>("[data-row-open]")?.focus();
    onFocused?.();
  }, [focusId, onFocused]);

  /** Sends `next` whole. Returns why it was refused, or null. */
  async function write(next: PlacePoint[]): Promise<string | null> {
    const parsed = parsePlacePoints(next);
    if ("error" in parsed) return parsed.error;
    setSaving(true);
    try {
      const updated = await updatePlace(place.id, { points: parsed.points });
      setWritten({
        from: placeRef.current,
        points: updated.points ?? parsed.points,
      });
      editing?.onSaved();
      return null;
    } catch (err) {
      console.error(err);
      return messageFromError(err, copy.saveFailed);
    } finally {
      setSaving(false);
    }
  }

  async function writeOrSay(next: PlacePoint[]) {
    const error = await write(next);
    if (error) toast.error(error);
    return !error;
  }

  /** Undone from the list as it is now, which may have moved on. */
  async function restore(point: PlacePoint, at: number) {
    try {
      const fresh = await getPlaceDetail(place.id);
      await writeOrSay(withPoint(fresh.points ?? [], point, at));
    } catch (err) {
      console.error(err);
      toast.error(messageFromError(err, copy.saveFailed));
    }
  }

  const run = {
    edit: (point: PlacePoint) => setForm(point),
    moveUp: (point: PlacePoint) =>
      void writeOrSay(movePoint(points, point.id, -1)),
    moveDown: (point: PlacePoint) =>
      void writeOrSay(movePoint(points, point.id, 1)),
    delete: (point: PlacePoint) => {
      const at = points.indexOf(point);
      void writeOrSay(withoutPoints(points, [point.id])).then((ok) => {
        if (ok)
          toast.done(copy.deleted(point.name), {
            label: t`Undo`,
            onPress: () => void restore(point, at),
          });
      });
    },
  };

  const full = points.length >= MAX_PLACE_POINTS;

  return (
    <section className={classes.section}>
      <SectionHeader
        title={title ?? PLACE_PAGE.copy.points}
        count={points.length > 0 ? points.length : undefined}
      />
      {points.length === 0 ? (
        <p className={classes.muted}>{copy.empty}</p>
      ) : (
        <div ref={listRef}>
          <RowList
            className={classes.section}
            keys={editing ? "all" : onShow ? "arrows" : "none"}
          >
            {points.map((point, index) => (
              <Row
                key={point.id}
                data-point-id={point.id}
                selected={point.id === lit}
                leading={<IconTile icon="place" hue={hue} />}
                title={point.name}
                subtitle={point.note}
                onOpen={
                  onShow &&
                  (() => {
                    setLit(point.id);
                    onShow(point);
                  })
                }
                trailing={
                  editing && (
                    <Menu
                      label={copy.options(point.name)}
                      title={point.name}
                      placement="bottom-end"
                      entries={placePointVerbs(true, index, points.length).map(
                        (verb) => ({
                          id: verb.id,
                          label: verb.label,
                          icon: verb.icon,
                          danger: verb.danger,
                          disabled: saving,
                          onSelect: () => run[verb.id](point),
                        }),
                      )}
                      trigger={(props) => (
                        <IconButton
                          {...props}
                          icon="overflow"
                          label={copy.options(point.name)}
                        />
                      )}
                    />
                  )
                }
              />
            ))}
          </RowList>
        </div>
      )}
      {editing && (
        <div>
          <Button
            compact
            icon="add"
            onClick={() => setForm(null)}
            {...(saving || full
              ? {
                  disabled: true,
                  disabledReason: saving ? t`Saving…` : copy.full,
                }
              : { disabled: false })}
          >
            {copy.add}
          </Button>
        </div>
      )}
      {editing && form !== undefined && (
        <PointDialog
          point={form}
          editing={editing}
          saving={saving}
          onSave={(point) => write(withPoint(points, point))}
          onClose={() => setForm(undefined)}
        />
      )}
    </section>
  );
}

/** Mounted for one point, so a refused save keeps what was typed. */
function PointDialog({
  point,
  editing,
  saving,
  onSave,
  onClose,
}: {
  point: PlacePoint | null;
  editing: PointEditing;
  saving: boolean;
  onSave: (point: PlacePoint) => Promise<string | null>;
  onClose: () => void;
}) {
  const [id] = useState(() => point?.id ?? crypto.randomUUID());
  const [seed] = useState(() => ({
    name: point?.name ?? "",
    position: positionText(point?.latitude, point?.longitude),
    note: point?.note ?? "",
  }));
  const [name, setName] = useState(seed.name);
  const [position, setPosition] = useState(seed.position);
  const [note, setNote] = useState(seed.note);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const reference = point
    ? pointBox(point.longitude, point.latitude)
    : editing.mapView;
  const isDirty =
    name !== seed.name || position !== seed.position || note !== seed.note;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (saving) return;
    setSubmitted(true);
    setError(null);
    const read = readPosition(position, reference);
    // Said under the field it is about (shared/DESIGN.md §11).
    if (!name.trim() || "error" in read) return;
    const refused = await onSave({
      id,
      name,
      latitude: read.latitude,
      longitude: read.longitude,
      note,
    });
    if (refused) setError(refused);
    else onClose();
  }

  const formId = `point-${id}`;
  return (
    <Dialog
      // Out of the way while the map is pressed; the pick or its Cancel brings
      // it back.
      open={!(picking && editing.pickingCoords)}
      title={point ? copy.editTitle : copy.addTitle}
      size="small"
      dismissible={!saving}
      onClose={() => {
        editing.onCancelPickCoords();
        onClose();
      }}
      discard={isDirty ? abandonConfirm("point", !point) : null}
      footer={(requestClose) => (
        <>
          <Button onClick={requestClose}>{t`Cancel`}</Button>
          <Button type="submit" form={formId} variant="filled" busy={saving}>
            {point ? copy.editSubmit : copy.addSubmit}
          </Button>
        </>
      )}
    >
      <form id={formId} className={classes.section} onSubmit={submit}>
        <TextField
          label={copy.name}
          hint={copy.nameHint}
          value={name}
          error={submitted && !name.trim() ? copy.nameMissing : undefined}
          maxLength={PLACE_POINT_NAME_MAX}
          onChange={(event) => setName(event.target.value)}
          data-autofocus
        />
        <PositionField
          value={position}
          onChange={setPosition}
          reference={reference}
          showError={submitted}
        />
        <div>
          <Button
            icon="place"
            onClick={() => {
              setPicking(true);
              editing.onPickCoords((lat, lng) =>
                setPosition(positionText(lat, lng)),
              );
            }}
          >
            {PLACE_FORM.copy.selectOnMap}
          </Button>
        </div>
        <TextArea
          label={copy.note}
          hint={copy.noteHint}
          minRows={2}
          value={note}
          maxLength={PLACE_POINT_NOTE_MAX}
          onChange={(event) => setNote(event.target.value)}
        />
        {error && <ErrorBanner message={error} />}
      </form>
    </Dialog>
  );
}
