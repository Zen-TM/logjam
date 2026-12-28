// A place's points on its page: the list, one point's verbs and the form a
// point is added and edited in, as Logjam Web's `PlacePointsSection.tsx`.
// Every write queues the whole list through the place's own update (ADR 0059),
// built from the mirror's freshest one, so it all works offline and as a guest.
//
// PRIVACY: names, notes and positions are as sensitive as the place's own.
// Nothing here logs one.
import { useRef, useState } from "react";
import * as Crypto from "expo-crypto";
import * as Location from "expo-location";
import { Text } from "react-native";
import {
  abandonConfirm,
  formatHeight,
  MAX_PLACE_POINTS,
  movePoint,
  parsePlacePoints,
  PLACE_FORM,
  PLACE_PAGE,
  PLACE_POINT_NAME_MAX,
  PLACE_POINT_NOTE_MAX,
  PLACE_POINTS_COPY as copy,
  placePointVerbs,
  pointBox,
  positionText,
  readPosition,
  t,
  withoutPoints,
  withPoint,
  type PlacePoint,
  type PlacePointVerbId,
  type ToastAction,
} from "@logjam/shared";

import { readLastMapCamera } from "../map/lastCamera";
import { useMapPick, type OpenPointPicker } from "../map/useMapPick";
import { getMirrorPlace, type MirrorPlace } from "../sync/mirrorStore";
import { updatePlaceLocal } from "../sync/outbox";
import { muted, makeStyles, useTheme } from "../theme";
import {
  BottomSheet,
  Button,
  ErrorBanner,
  FormStack,
  IconButton,
  PositionField,
  Row,
  SectionHeader,
  TextField,
} from "../ui";

/** How near the place the map's centre must be to seed the picker: about 2 km.
 *  Further off, the map was last looking somewhere else. */
const NEAR_DEGREES = 0.02;
/** A fix this young and this good is used as it is. */
const FRESH_FIX = { maxAge: 20_000, requiredAccuracy: 50 };
const FIX_WAIT_MS = 20_000;

export function PlacePointsSection({
  place,
  owned,
  title,
  onShow,
  onPickOnMap,
  onNotify,
}: {
  place: MirrorPlace;
  owned: boolean;
  title: string;
  onShow?: (point: PlacePoint) => void;
  onPickOnMap: OpenPointPicker;
  onNotify: (
    text: string,
    tone: "done" | "error",
    action?: ToastAction,
  ) => void;
}) {
  const theme = useTheme();
  const styles = useStyles();
  const points = place.points ?? [];
  const full = points.length >= MAX_PLACE_POINTS;
  /** The point whose verbs are open. */
  const [chosenId, setChosenId] = useState<string | null>(null);
  /** The form: the point edited, or an id for a new one. Null is closed. */
  const [form, setForm] = useState<{ id: string; isNew: boolean } | null>(null);
  const [seed, setSeed] = useState({ name: "", position: "", note: "" });
  const [name, setName] = useState("");
  const [position, setPosition] = useState("");
  const [note, setNote] = useState("");
  const [asked, setAsked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [finding, setFinding] = useState(false);
  const [fixHint, setFixHint] = useState<string | undefined>(undefined);
  /** Which fix request may still fill the form: a later form, or a typed or
   *  picked position, has moved on. */
  const fixRequest = useRef(0);

  function dropFix() {
    fixRequest.current += 1;
    setFinding(false);
    setFixHint(undefined);
    setError(null);
  }

  const chosenIndex = points.findIndex((point) => point.id === chosenId);
  const chosen = points[chosenIndex] ?? null;
  const reference = pointBox(place.longitude, place.latitude);

  const mapPick = useMapPick((picked) => {
    dropFix();
    setPosition(positionText(picked.latitude, picked.longitude));
  });

  /** Writes what `next` makes of the freshest list. Why not, or null. */
  async function write(
    next: (list: PlacePoint[]) => PlacePoint[],
  ): Promise<string | null> {
    try {
      const fresh = (await getMirrorPlace(place.id))?.points ?? [];
      const parsed = parsePlacePoints(next(fresh));
      if ("error" in parsed) return parsed.error;
      await updatePlaceLocal(place.id, { points: parsed.points });
      return null;
    } catch (err) {
      console.error(err);
      return copy.saveFailed;
    }
  }

  const writeOrSay = async (next: (list: PlacePoint[]) => PlacePoint[]) => {
    const refused = await write(next);
    if (refused) onNotify(refused, "error");
    return !refused;
  };

  function openForm(point: PlacePoint | null) {
    const start = {
      name: point?.name ?? "",
      position: positionText(point?.latitude, point?.longitude),
      note: point?.note ?? "",
    };
    setSeed(start);
    setName(start.name);
    setPosition(start.position);
    setNote(start.note);
    setAsked(false);
    dropFix();
    setChosenId(null);
    setForm({ id: point?.id ?? Crypto.randomUUID(), isNew: !point });
  }

  const run: Record<PlacePointVerbId, (point: PlacePoint) => void> = {
    edit: (point) => openForm(point),
    // The sheet stays, so a point can be walked up the list.
    moveUp: (point) => void writeOrSay((list) => movePoint(list, point.id, -1)),
    moveDown: (point) =>
      void writeOrSay((list) => movePoint(list, point.id, 1)),
    delete: (point) => {
      const at = chosenIndex;
      setChosenId(null);
      void writeOrSay((list) => withoutPoints(list, [point.id])).then((ok) => {
        if (ok)
          onNotify(copy.deleted(point.name), "done", {
            label: t`Undo`,
            onPress: () =>
              void writeOrSay((list) => withPoint(list, point, at)),
          });
      });
    },
  };

  async function fillMyPosition() {
    setError(null);
    setFinding(true);
    const request = ++fixRequest.current;
    const stale = () => request !== fixRequest.current;
    try {
      // Checked, never requested: a permission window can't be raised over an
      // open sheet (mobile/DESIGN.md §4). The map asks when it first opens.
      const { status } = await Location.getForegroundPermissionsAsync();
      if (stale()) return;
      if (status !== "granted") {
        setError(copy.noPermission);
        return;
      }
      // One fix, asked for by a press: no watcher (ADR 0010).
      const fix =
        (await Location.getLastKnownPositionAsync(FRESH_FIX)) ??
        (await Promise.race([
          Location.getCurrentPositionAsync({
            accuracy: Location.Accuracy.High,
          }),
          new Promise<null>((resolve) =>
            setTimeout(() => resolve(null), FIX_WAIT_MS),
          ),
        ]));
      if (stale()) return;
      if (!fix) {
        setError(copy.noFix);
        return;
      }
      const { latitude, longitude, accuracy } = fix.coords;
      setPosition(positionText(latitude, longitude));
      setFixHint(
        accuracy == null ? undefined : copy.accuracy(formatHeight(accuracy)),
      );
    } catch (err) {
      console.error(err);
      if (!stale()) setError(copy.noFix);
    } finally {
      if (!stale()) setFinding(false);
    }
  }

  function selectOnMap() {
    const read = readPosition(position, reference);
    const centre = readLastMapCamera()?.center;
    const near =
      centre &&
      Math.abs(centre[0] - place.longitude) < NEAR_DEGREES &&
      Math.abs(centre[1] - place.latitude) < NEAR_DEGREES;
    // What the form holds, else the map's centre where it was looking here,
    // else the place.
    const from = !("error" in read)
      ? { latitude: read.latitude, longitude: read.longitude }
      : near
        ? { latitude: centre[1], longitude: centre[0] }
        : { latitude: place.latitude, longitude: place.longitude };
    mapPick.leave(() => onPickOnMap(from));
  }

  async function save() {
    if (!form) return;
    setAsked(true);
    setError(null);
    const read = readPosition(position, reference);
    // Said under the field it is about (shared/DESIGN.md §11).
    if (!name.trim() || "error" in read) return;
    const point = {
      id: form.id,
      name,
      latitude: read.latitude,
      longitude: read.longitude,
      note,
    };
    const refused = await write((list) => withPoint(list, point));
    if (refused) setError(refused);
    else setForm(null);
  }

  const dirty =
    name !== seed.name || position !== seed.position || note !== seed.note;

  return (
    <>
      <SectionHeader
        title={title}
        count={points.length > 0 ? points.length : undefined}
      />
      {points.length === 0 ? (
        <Text style={styles.muted}>{copy.empty}</Text>
      ) : (
        points.map((point) => (
          <Row
            key={point.id}
            icon="place"
            hue={theme.accent}
            title={point.name}
            subtitle={point.note}
            onPress={onShow && (() => onShow(point))}
            right={
              owned ? (
                <IconButton
                  icon="overflow"
                  accessibilityLabel={copy.options(point.name)}
                  onPress={() => setChosenId(point.id)}
                />
              ) : undefined
            }
          />
        ))
      )}
      {owned ? (
        <Row
          icon="add"
          title={copy.add}
          disabled={full}
          disabledReason={copy.full}
          onPress={() => openForm(null)}
        />
      ) : null}

      <BottomSheet
        visible={chosen !== null}
        // Choices only: nothing typed to lose.
        discard={null}
        onClose={() => setChosenId(null)}
        title={chosen?.name ?? PLACE_PAGE.copy.points}
      >
        {chosen
          ? placePointVerbs(owned, chosenIndex, points.length).map((verb) => (
              <Row
                key={verb.id}
                icon={verb.icon}
                hue={verb.danger ? theme.warning : theme.accent}
                title={verb.label}
                onPress={() => run[verb.id](chosen)}
              />
            ))
          : null}
      </BottomSheet>

      <BottomSheet
        visible={form !== null && !mapPick.away}
        discard={dirty ? abandonConfirm("point", form?.isNew ?? false) : null}
        onClose={() => {
          dropFix();
          setForm(null);
        }}
        title={form?.isNew ? copy.addTitle : copy.editTitle}
        footer={
          <FormStack>
            {error ? <ErrorBanner message={error} /> : null}
            <Button
              label={form?.isNew ? copy.addSubmit : copy.editSubmit}
              icon="done"
              onPress={() => void save()}
            />
          </FormStack>
        }
      >
        <FormStack>
          <TextField
            label={copy.name}
            hint={copy.nameHint}
            value={name}
            onChangeText={(next) => {
              setName(next);
              setError(null);
            }}
            error={
              asked && !name.trim() ? PLACE_FORM.copy.nameMissing : undefined
            }
            maxLength={PLACE_POINT_NAME_MAX}
            autoCapitalize="sentences"
          />
          <PositionField
            value={position}
            onChangeText={(next) => {
              dropFix();
              setPosition(next);
            }}
            reference={reference}
            showError={asked}
            hint={fixHint}
          />
          <Button
            label={copy.useMyPosition}
            icon="locate"
            variant="outlineAccent"
            loading={finding}
            onPress={() => void fillMyPosition()}
          />
          <Button
            label={PLACE_FORM.copy.selectOnMap}
            icon="place"
            variant="outlineAccent"
            onPress={selectOnMap}
          />
          <TextField
            label={copy.note}
            hint={copy.noteHint}
            value={note}
            onChangeText={setNote}
            maxLength={PLACE_POINT_NOTE_MAX}
            multiline
            autoCapitalize="sentences"
          />
        </FormStack>
      </BottomSheet>
    </>
  );
}

const useStyles = makeStyles((theme, textRole) => ({
  muted: { ...muted(theme, textRole.detail) },
}));
