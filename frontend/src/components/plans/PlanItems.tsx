// A plan's "On the map" view: its places and ways in the rows and hues
// their own pages use, each saying who added it. Opening a place or a route
// fits the map to it; a way's file downloads, which is also first in its ⋯
// (`planItemVerbs`). A photo opens in the viewer and a PDF in a tab of its own,
// under their own heading: neither is on the map.
import { useState } from "react";
import {
  mediaSkippedSentence,
  PLAN_DOCUMENTS,
  planDocumentKind,
  planItemDeleteConfirm,
  planItemVerbs,
  PLAN_ITEM_VERBS,
  TRIP_PLAN_PAGE,
  splitPlanFiles,
  tripPlanAddedByLine,
  tripPlanSavedMessage,
  type PlanItemAddVerbId,
  type PlanItemVerbId,
  type PlanVerb,
  type TripPlanFile,
  type TripPlanItem,
  type TripPlanPlace,
  type TripPlanRoute,
  type TripPlanView,
  displayUnits,
  recordedFileLabel,
  t,
} from "@logjam/shared";
import {
  Button,
  EmptyState,
  IconButton,
  IconTile,
  ListEnd,
  Menu,
  Row,
  SectionHeader,
  type Glyph,
} from "../../ui";
import ConfirmDialog from "../dialogs/ConfirmDialog";
import Lightbox from "../media/Lightbox";
import { useToast } from "../feedback/ToastProvider";
import { messageFromError } from "../../errors/messageFromError";
import { deletePlanItem, type RefetchPlan, savePlanItem } from "../../plansApi";
import { downloadFile } from "../sidebar/panels/mapsModel";
import { menuEntries } from "./planMenu";
import { pickedRow, PlanPickTile, type PlanPicking } from "./PlanBulkBar";
import PlanItemEditDialog from "./PlanItemEditDialog";
import type { PointPick } from "./PlanPlaceFields";
import classes from "./plans.module.css";

const copy = TRIP_PLAN_PAGE.copy;
const saveLabel = PLAN_ITEM_VERBS.find((verb) => verb.id === "save")!.label;

function look(item: TripPlanItem): { icon: Glyph; hue: string; title: string } {
  switch (item.kind) {
    case "place":
      return { icon: "place", hue: "var(--color-accent)", title: item.name };
    case "route":
      return { icon: "route", hue: "var(--hue-route)", title: item.name };
    case "media": {
      const title = item.item.displayName ?? item.item.filename;
      const document = planDocumentKind(item.item.mediaType);
      if (document)
        return {
          icon: document === "photo" ? "photo" : "attachment",
          hue: "var(--hue-import)",
          title,
        };
      return {
        icon: item.item.origin === "track" ? "track" : "importedFile",
        hue:
          item.item.origin === "track"
            ? "var(--hue-track)"
            : "var(--hue-import)",
        title,
      };
    }
  }
}

/** Save a file's stored bytes, presigned in the full fetch. */
const saveFile = (file: TripPlanFile) =>
  downloadFile(file.downloadUrl ?? file.item.displayUrl);

const sameItem = (a: TripPlanItem, b: TripPlanItem) =>
  a.kind === b.kind && a.id === b.id;

export default function PlanItems({
  pointPick,
  picking,
  plan,
  myUserId,
  onChanged,
  onSaved,
  add,
  onAdd,
  onView,
}: {
  pointPick: PointPick;
  picking: PlanPicking;
  plan: TripPlanView;
  myUserId: string | null;
  /** Fetch the plan again; `quiet` after a write whose failure was just said. */
  onChanged: RefetchPlan;
  /** The caller's own lists or storage changed: a copy landed, or a thing
   *  they were charged for went. */
  onSaved: () => void;
  /** The one Add a place, way or file button's menu; none on an archived plan. */
  add: {
    label: string;
    icon: Glyph;
    verbs: PlanVerb<PlanItemAddVerbId>[];
  } | null;
  onAdd: (verb: PlanItemAddVerbId) => void;
  /** A place's or way's page, one step inside the plan. */
  onView: (item: TripPlanPlace | TripPlanRoute) => void;
}) {
  const toast = useToast();
  const [saving, setSaving] = useState<TripPlanItem | null>(null);
  const [deleting, setDeleting] = useState<TripPlanItem | null>(null);
  const [editing, setEditing] = useState<TripPlanItem | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const archived = plan.archivedAt != null;

  const all: TripPlanItem[] = [...plan.places, ...plan.routes, ...plan.files];
  const { ways, documents } = splitPlanFiles(plan.files);
  const groups: readonly (readonly [string, TripPlanItem[]])[] = [
    [copy.itemsPlaces, plan.places],
    [copy.itemsWays, [...plan.routes, ...ways]],
    [PLAN_DOCUMENTS.title, documents],
  ];
  const photos = documents.flatMap((file) =>
    planDocumentKind(file.item.mediaType) === "photo" ? [file.item] : [],
  );
  const shown = groups.filter(([, items]) => items.length > 0);

  /** The reply, or null once a failure was said. */
  async function run<T>(
    action: () => Promise<T>,
    failure: string,
  ): Promise<{ reply: T } | null> {
    setBusy(true);
    try {
      return { reply: await action() };
    } catch (err) {
      console.error(err);
      toast.error(messageFromError(err, failure));
      return null;
    } finally {
      setBusy(false);
    }
  }

  const runners = (item: TripPlanItem): Record<PlanItemVerbId, () => void> => ({
    download: () => item.kind === "media" && saveFile(item),
    save: () => setSaving(item),
    edit: () => setEditing(item),
    delete: () => setDeleting(item),
  });

  // The empty state's button and the end of the list's are the same one.
  const addCopy = !archived && add && (
    <Menu
      label={add.label}
      title={add.label}
      entries={menuEntries(add.verbs, onAdd)}
      trigger={(props) => (
        <Button
          {...props}
          variant="filled"
          icon={add.icon}
          trailingIcon="expand"
        >
          {add.label}
        </Button>
      )}
    />
  );

  const deleteCopy = deleting
    ? planItemDeleteConfirm(
        look(deleting).title,
        deleting.kind === "place" ? deleting.media.length : 0,
      )
    : null;
  return (
    <div className={classes.list}>
      {/* The dialogs stay mounted when a refetch empties the plan. */}
      {shown.length === 0 && !archived && (
        <EmptyState icon="place" title={copy.itemsEmpty} actions={addCopy} />
      )}
      {shown.map(([heading, items]) => (
        <div key={heading} className={classes.block}>
          {/* A heading needs a second group to divide from (shared/DESIGN.md §2). */}
          {shown.length > 1 && (
            <SectionHeader title={heading} count={items.length} />
          )}
          {items.map((item) => {
            const { icon, hue, title } = look(item);
            const file = item.kind === "media" ? item : null;
            const document = file && planDocumentKind(file.item.mediaType);
            const verbs = planItemVerbs(
              plan.myRole,
              {
                kind: item.kind,
                mine: item.addedBy?.id === myUserId,
                mediaType: file?.item.mediaType,
              },
              { archived },
            );
            const run = runners(item);
            return (
              <Row
                key={`${item.kind}:${item.id}`}
                title={title}
                subtitle={[
                  // On everything you added yourself it would only repeat.
                  item.addedBy?.id === myUserId
                    ? null
                    : tripPlanAddedByLine(item.addedBy),
                  file && recordedFileLabel(file.item),
                  file &&
                    (document
                      ? PLAN_DOCUMENTS.openHint
                      : copy.itemDownloadHint),
                ]
                  .filter(Boolean)
                  .join(" · ")}
                {...pickedRow(picking, item.id)}
                leading={
                  <PlanPickTile
                    id={item.id}
                    name={title}
                    tile={<IconTile icon={icon} hue={hue} />}
                    picking={picking}
                  />
                }
                // A PDF opens in a tab of its own, the browser's to draw.
                // Not while dimmed: a link would still open it.
                href={
                  document === "pdf" && !pickedRow(picking, item.id).disabled
                    ? file?.item.displayUrl
                    : undefined
                }
                external
                // A presigned link is another origin, so the row's own
                // `download` would be ignored: it goes through downloadFile.
                onOpen={() => {
                  if (file) {
                    if (document === "photo") return setViewing(file.id);
                    return saveFile(file);
                  }
                  if (item.kind !== "media") onView(item);
                }}
                trailing={
                  verbs.length > 0 && !picking.selecting ? (
                    <Menu
                      label={t`Actions for ${title}`}
                      title={title}
                      placement="right-start"
                      entries={menuEntries(verbs, (id) => run[id]())}
                      trigger={(props) => (
                        <IconButton
                          {...props}
                          icon="overflow"
                          label={t`Actions for ${title}`}
                        />
                      )}
                    />
                  ) : undefined
                }
              />
            );
          })}
        </div>
      ))}
      {shown.length > 0 && !archived && <ListEnd>{addCopy}</ListEnd>}

      {viewing && photos.some((photo) => photo.id === viewing) && (
        <Lightbox
          items={photos}
          startId={viewing}
          onClose={() => setViewing(null)}
        />
      )}
      <ConfirmDialog
        open={saving != null}
        copy={{
          confirmTitle: saveLabel,
          confirmBody: copy.saveCopyLine,
          confirmLabel: saveLabel,
          tone: "filled",
        }}
        busy={busy}
        onClose={() => setSaving(null)}
        onConfirm={() => {
          if (!saving) return;
          const item = saving;
          void run(
            () => savePlanItem(plan.id, item.kind, item.id),
            copy.saveCopyFailed,
          ).then((done) => {
            setSaving(null);
            // Gone or no longer theirs: the plan as it now is says why.
            if (!done) return onChanged({ quiet: true });
            const { mediaSkipped = 0, mediaOutOfSpace } = done.reply;
            const skipped = mediaSkippedSentence(
              mediaSkipped,
              mediaOutOfSpace === true,
            );
            const saved = tripPlanSavedMessage(item.kind);
            if (skipped) toast.error(`${saved} ${skipped}`);
            else toast.done(saved);
            onSaved();
          });
        }}
      />
      <ConfirmDialog
        open={deleteCopy != null}
        copy={deleteCopy}
        busy={busy}
        onClose={() => setDeleting(null)}
        onConfirm={() => {
          if (!deleting) return;
          const item = deleting;
          void run(
            () => deletePlanItem(plan.id, item.kind, item.id),
            copy.itemDeleteFailed,
          ).then((done) => {
            setDeleting(null);
            if (done) {
              toast.done(copy.itemDeleted);
              onSaved();
            }
            onChanged(done ? undefined : { quiet: true });
          });
        }}
      />
      {editing && (
        <PlanItemEditDialog
          // The units are in the key: the form's length text is in one unit, so
          // a change of units opens it afresh rather than saving feet as
          // metres. Guard: `lengthFieldClients.test.ts` ("every form of a
          // length field converts it").
          key={displayUnits()}
          planId={plan.id}
          pointPick={pointPick}
          opened={editing}
          // Follows the refetched plan, so a 409's re-read reaches the form.
          item={all.find((each) => sameItem(each, editing))}
          onStale={() => onChanged({ quiet: true })}
          onClose={() => setEditing(null)}
          onSaved={(saved) => {
            setEditing(null);
            onChanged({ savedRow: saved });
          }}
        />
      )}
    </div>
  );
}
