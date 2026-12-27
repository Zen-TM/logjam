import { useRef, useState } from "react";
import {
  importContents,
  importFailureMessage,
  needsImportChoice,
  planImport,
  WAY_IMPORT,
  t,
  type ImportChoice,
  type ImportContents,
  type PlannedPlace,
  type ScopedCustomFieldDef,
} from "@logjam/shared";
import type { TPlaceType } from "../../../placeUtils";
import ImportPreviewDialog from "../../dialogs/ImportPreviewDialog";
import { useToast } from "../../feedback/ToastProvider";
import {
  afterPaint,
  readImportFile,
  uploadWay,
  WAY_IMPORT_ACCEPT,
  type ReadImport,
} from "./wayImport";

/** What the import preview needs to send a file's waypoints to Places. */
export type WaypointImport = {
  placeTypes: TPlaceType[];
  onPlaceTypesChange: (types: TPlaceType[]) => void;
  placeDefs: ScopedCustomFieldDef[];
  onPlaceDefsChange: (defs: ScopedCustomFieldDef[]) => void;
  uiPreferences: unknown;
  /** Hands the places to the Places import, which matches and saves them, with
   *  the ids of the Ways this import saved so its Undo takes them away too. */
  onWaypoints: (
    places: PlannedPlace[],
    placeTypeId: string,
    wayIds: string[],
  ) => void;
};

type ImportSource = {
  /** The friend who sent the file. */
  sentBy: string | null;
  /** Places' import: its points default to Places. */
  fromPlaces: boolean;
};

type Preview = {
  read: ReadImport;
  contents: ImportContents;
  fromPlaces: boolean;
};

/**
 * The Ways list's and the map's Layers "Import a file": one hidden picker, so
 * both open the same thing. Render `input` once; call `openPicker` from a row.
 * One import at a time, as `MediaUpload` locks while it uploads. A file with
 * several tracks or any waypoints opens the import preview, when `waypoints`
 * says where the waypoints can go. With `planId`, the file goes into that plan
 * instead of the account, as one Way.
 */
export function useWayImport(
  onImported: () => void,
  planId?: string,
  waypoints?: WaypointImport,
) {
  const toast = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  // Told when the running import ends with nothing saved.
  const nothingSaved = useRef<() => void>(undefined);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [saving, setSaving] = useState<{ done: number; total: number } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);

  async function importFile(file: File, { sentBy, fromPlaces }: ImportSource) {
    // The toast stays until this ends, and the parse waits for it to be drawn:
    // a big file's parse blocks the page for seconds.
    const stop = toast.busy(t`Importing…`);
    try {
      await afterPaint();
      const read = await readImportFile(file, sentBy);
      const contents = importContents(read.parsed);
      if (planId || !waypoints || !needsImportChoice(contents)) {
        await uploadWay(read, { name: read.name, features: null }, planId);
        toast.done(
          planId
            ? WAY_IMPORT.addedToPlan(read.name)
            : (fromPlaces ? WAY_IMPORT.savedInWays : WAY_IMPORT.saved)(
                read.name,
              ),
        );
        onImported();
      } else {
        setPreview({ read, contents, fromPlaces });
        return;
      }
    } catch (err) {
      toast.error(importFailureMessage(err, WAY_IMPORT.failed));
      nothingSaved.current?.();
    } finally {
      stop();
    }
    busy.current = false;
  }

  function closePreview() {
    setPreview(null);
    setSaving(null);
    setError(null);
    busy.current = false;
  }

  async function saveChoice(choice: ImportChoice, placeTypeId: string) {
    if (!preview || !waypoints) return;
    const { read, contents, fromPlaces } = preview;
    const plan = planImport(contents, choice, read.name);
    setError(null);
    const wayIds: string[] = [];
    let saved = 0;
    try {
      for (const way of plan.ways) {
        setSaving({ done: saved, total: plan.ways.length });
        const id = await uploadWay(read, way);
        if (id) wayIds.push(id);
        saved++;
      }
    } catch (err) {
      const message = importFailureMessage(err, WAY_IMPORT.failed);
      if (saved === 0) {
        setSaving(null);
        setError(message);
        return;
      }
      // Retrying would save the first ones again, so it ends here.
      onImported();
      toast.error(t`Saved ${saved} of ${plan.ways.length} Ways. ${message}`);
      closePreview();
      return;
    }
    closePreview();
    if (plan.ways.length > 0) {
      toast.done(
        plan.ways.length === 1
          ? (fromPlaces ? WAY_IMPORT.savedInWays : WAY_IMPORT.saved)(
              plan.ways[0].name,
            )
          : (fromPlaces ? WAY_IMPORT.savedManyInWays : WAY_IMPORT.savedMany)(
              plan.ways.length,
            ),
      );
      onImported();
    }
    if (plan.places.length > 0)
      waypoints.onWaypoints(plan.places, placeTypeId, wayIds);
  }

  function start(
    file: File,
    source: ImportSource = { sentBy: null, fromPlaces: false },
    onNothingSaved?: () => void,
  ) {
    if (busy.current) return false;
    busy.current = true;
    nothingSaved.current = onNothingSaved;
    void importFile(file, source);
    return true;
  }

  const input = (
    <>
      <input
        ref={inputRef}
        type="file"
        accept={WAY_IMPORT_ACCEPT}
        hidden
        data-testid="way-import-input"
        onChange={(event) => {
          const file = event.target.files?.[0];
          // Reset so choosing the same file again still fires.
          event.target.value = "";
          if (file) start(file);
        }}
      />
      {preview && waypoints && (
        <ImportPreviewDialog
          contents={preview.contents}
          fileName={preview.read.name}
          pointsAsPlaces={preview.fromPlaces}
          placeTypes={waypoints.placeTypes}
          onPlaceTypesChange={waypoints.onPlaceTypesChange}
          placeDefs={waypoints.placeDefs}
          onPlaceDefsChange={waypoints.onPlaceDefsChange}
          uiPreferences={waypoints.uiPreferences}
          saving={saving}
          error={error}
          onImport={(choice, placeTypeId) =>
            void saveChoice(choice, placeTypeId)
          }
          onClose={() => {
            closePreview();
            nothingSaved.current?.();
          }}
        />
      )}
    </>
  );
  return {
    // A second pick while one runs has nothing to add: the toast already says so.
    openPicker: () => {
      if (!busy.current) inputRef.current?.click();
    },
    input,
    /** A file got some other way than the picker: a friend's, from the Inbox.
     *  False when another import is running and this one was not taken. */
    importFile: (file: File, sentBy: string | null) =>
      start(file, { sentBy, fromPlaces: false }),
    /** Asked before fetching a file for `importFile`. */
    importRunning: () => busy.current,
    /** A file Places' import was given: its points default to Places. False
     *  when another import is running and this one was not taken. */
    importFromPlaces: (file: File, onNothingSaved: () => void) =>
      start(file, { sentBy: null, fromPlaces: true }, onNothingSaved),
  };
}
