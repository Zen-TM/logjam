// Logging and editing a trip: Logjam Web's `TripLogDialog.tsx` and Logjam GPS's
// `logs/TripEditSheet.tsx`. One form for both modes.
import { ATTRIBUTE_NOUN, ROUTE_NOUN } from "../tripLogFields.js";
import type { ScreenContract } from "./types.js";
import { t } from "../i18n.js";

export const TRIP_FORM = {
  id: "logs.tripForm",
  question: t`What did I do that day?`,
  sections: [
    { key: "date" },
    // The places picker, and a track being logged as a trip.
    { key: "places" },
    { key: "title" },
    { key: "type" },
    { key: "notes" },
    { key: "attributes" },
    // Values kept from when the trip was another type; only keep or remove.
    { key: "leftover" },
    // Both clients take photos and ways, logging and editing. Logjam GPS holds
    // the picks until Save; Logjam Web uploads them against a draft trip.
    { key: "photos" },
    // A trip keeps a way as a copy of its file, so every ADD_WAY source but the
    // pen ends up as a track on the trip.
    { key: "routes" },
  ],
  copy: {
    addTitle: t`Log a trip`,
    editTitle: t`Edit trip`,
    addSubmit: t`Log trip`,
    saveSubmit: t`Save changes`,
    logged: t`Trip logged.`,
    saved: t`Trip saved.`,
    saveFailed: t`Couldn't save this trip.`,
    fixFields: t`Fix the highlighted fields.`,

    date: t`Date`,
    dateMissing: t`A trip needs a date.`,
    futureDate: t`This date is in the future.`,
    dates: t`Dates`,
    outingHint: t`Log each car-to-car outing as its own trip, for example one for Saturday and one for Sunday.`,
    addEndDate: t`Add an end date`,
    removeEndDate: t`Remove end date`,
    places: t`Places`,
    noPlaces: t`No places linked`,
    title: t`Title`,
    type: t`Type`,
    typeStarHint: t`The starred type sets the trip's icon.`,
    typeCanyoningHint: t`Trips with a linked canyon are always tagged canyoning.`,
    notes: t`Notes`,
    notesPlaceholder: t`Conditions, observations…`,
    attributes: t`Trip ${ATTRIBUTE_NOUN.many}`,
    leftover: t`Leftover ${ATTRIBUTE_NOUN.many}`,
    leftoverNote: t`These ${ATTRIBUTE_NOUN.many} are left over from when this trip was saved as a different type.`,
    photos: t`Photos & videos`,
    routes: ROUTE_NOUN.many,
    // Under a photo or a way picked on a trip not yet saved, until Save queues it.
    stagedHint: t`Added to the trip when you save.`,
    // What every source says before it is picked: a trip gets a copy, never the
    // original, so the original is not touched.
    wayCopiedHint: t`The trip gets a copy of the file. The original stays where it is.`,
    pickFailed: t`Couldn't add that photo or video. Try again.`,
    loggedNotAll: t`Trip logged. Some photos, videos or routes couldn't be added: add them from the trip.`,
    savedNotAll: t`Trip saved. Some photos, videos or routes couldn't be added: add them from the trip.`,
  },
} as const satisfies ScreenContract;

/** What an empty title falls back to: the places' names, else this. */
export function tripTitleHint(derivedTitle: string | null): string {
  return derivedTitle === null
    ? t`Defaults to “Untitled trip”`
    : t`Defaults to ${derivedTitle}`;
}
