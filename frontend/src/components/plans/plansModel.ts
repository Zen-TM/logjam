// The pure decisions of Plans' pages that Logjam Web draws itself (the print
// summary, where the map fits), out of the components so a test can
// hold them (frontend/DESIGN.md §4). The edit forms' own are in shared.
import {
  currentTripPlanAnswers,
  planExtent,
  TRIP_PLAN_FORM_PRESETS,
  TRIP_PLAN_PRINTED_COLUMNS,
  TRIP_PLAN_PRINTED_PRESETS,
  tripPlanAnswerText,
  tripPlanRoleWord,
  t,
} from "@logjam/shared";
import { placesBounds } from "../sidebar/panels/placesModel";
import type {
  TripPlanFormPresetId,
  TripPlanFormView,
  TripPlanView,
} from "@logjam/shared";

export type SummaryParts = {
  writeUp: boolean;
  going: boolean;
  /** The printable forms ticked, by preset. */
  presets: readonly TripPlanFormPresetId[];
};

/** The preset forms the summary may print: those everyone in the plan
 *  sees, whose fillers were told members may print them
 *  (`tripPlanVisibilityLine`), one per printed preset. */
export function summaryForms(
  plan: Pick<TripPlanView, "forms">,
): (TripPlanFormView & { preset: TripPlanFormPresetId })[] {
  return TRIP_PLAN_PRINTED_PRESETS.flatMap((preset) => {
    const form = plan.forms.find(
      (each) => each.preset === preset && each.visibleTo === "members",
    );
    return form ? [{ ...form, preset }] : [];
  });
}

/** One table of a preset form's answers: a row per person going who
 *  answered, a column per question the preset prints that is still its
 *  kind, headed by its label now. A question a leader removed, or turned
 *  into something else ("Medications"), is not printed. */
function answerTable(
  form: TripPlanFormView & { preset: TripPlanFormPresetId },
  going: ReadonlySet<string>,
) {
  const preset = TRIP_PLAN_FORM_PRESETS[form.preset];
  const columns = (TRIP_PLAN_PRINTED_COLUMNS[form.preset] ?? []).flatMap(
    (id) => {
      const question = form.questions.find((each) => each.id === id);
      const was = preset.questions.find((each) => each.id === id);
      return question && question.kind === was?.kind ? [question] : [];
    },
  );
  if (columns.length === 0) return [];
  const answers = [...form.answers, ...(form.myAnswer ? [form.myAnswer] : [])];
  const rows = answers
    .filter((answer) => going.has(answer.user.id))
    .map((answer) => {
      const values = currentTripPlanAnswers(form.questions, answer.answers);
      return [
        answer.user.username,
        ...columns.map((question) =>
          tripPlanAnswerText(question, values[question.id]),
        ),
      ];
    })
    .sort((a, b) => a[0].localeCompare(b[0]));
  return [
    {
      preset: form.preset,
      caption: preset.title,
      head: [t`Name`, ...columns.map((each) => each.label)],
      rows,
    },
  ];
}

/**
 * What the print summary holds, for someone not on the trip.
 * PRIVACY: never a place, a coordinate, a way, a map, another form, anyone's
 * medical answers or anyone not going: only the write-up, who's going, and
 * the printed presets' named questions (`TRIP_PLAN_PRINTED_COLUMNS`), from
 * forms everyone in the plan sees. Guard: plansModel.test.ts.
 */
export function planSummary(plan: TripPlanView, parts: SummaryParts) {
  const active = plan.members.filter((member) => member.status === "active");
  const going = new Set(active.map((member) => member.user.id));
  return {
    name: plan.name,
    leaders: active
      .filter((member) => member.role === "leader")
      .map((member) => member.user.username),
    sections: parts.writeUp
      ? plan.sections.map(({ title, body }) => ({ title, body }))
      : [],
    going: parts.going
      ? active.map((member) => [
          member.user.username,
          tripPlanRoleWord(member.role),
        ])
      : [],
    tables: summaryForms(plan)
      .filter((form) => parts.presets.includes(form.preset))
      .flatMap((form) => answerTable(form, going)),
  };
}

/** What a person added, counted as the leave dialog prices it. */
export function addedBy(plan: TripPlanView, userId: string) {
  const mine = <T extends { addedBy: { id: string } | null }>(items: T[]) =>
    items.filter((item) => item.addedBy?.id === userId);
  const places = mine(plan.places);
  const files = [
    ...mine(plan.files),
    ...places.flatMap((place) => place.media),
  ];
  return {
    places: places.length,
    ways: mine(plan.routes).length + mine(plan.files).length,
    bytes: files.reduce((sum, file) => sum + Number(file.sizeBytes), 0),
  };
}

/** A plan place or way with its page open, and the page it was opened from
 *  (a way's linked place), which Back returns to. */
export type PlanViewed = {
  kind: "place" | "route";
  id: string;
  from?: PlanViewed;
};

/** What a press on the map's pin or line is of the plan's own; null for the
 *  user's, which opens as with no plan. */
export function planPressed(
  plan: Pick<TripPlanView, "places" | "routes"> | null | undefined,
  kind: PlanViewed["kind"],
  id: string | null,
): PlanViewed | null {
  const items: readonly { id: string }[] =
    (kind === "place" ? plan?.places : plan?.routes) ?? [];
  return id && items.some((item) => item.id === id) ? { kind, id } : null;
}

/** The box the map fits to when a plan opens, as MapLibre's `fitBounds` takes
 *  it. Padded 10% with a 2 km minimum edge by `placesBounds`, which Logjam GPS
 *  does not share: its `planBbox` frames a place at about 1 km, unpadded. */
export function planBounds(
  plan: Pick<TripPlanView, "places" | "routes">,
): [number, number, number, number] | null {
  const extent = planExtent(plan);
  const box =
    extent &&
    placesBounds([
      { longitude: extent.west, latitude: extent.south },
      { longitude: extent.east, latitude: extent.north },
    ]);
  return box && [box.west, box.south, box.east, box.north];
}
