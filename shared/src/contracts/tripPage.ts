// A trip's page: Logjam Web's `TripDetailPanel.tsx` and Logjam GPS's
// `logs/TripDetailScreen.tsx`. Its verbs are `TRIP_VERBS` (surface "page"),
// all behind the ⋯: the page has no verb it puts first.
import { TRIP_FORM } from "./tripForm.js";
import { WEATHER } from "./weather.js";
import type { ScreenContract } from "./types.js";
import { t } from "../i18n.js";

export const TRIP_PAGE = {
  id: "logs.tripPage",
  question: t`What did I do that day?`,
  sections: [
    // The date, the title and the trip's types.
    { key: "hero" },
    { key: "places" },
    // The linked places' river gauges, as they read on this trip's date and
    // now. Absent when no linked place has a gauge or no date has a value.
    { key: "gauge" },
    // The weather on the trip's date at its linked places, behind a press
    // (`tripWeatherView`). Absent with no linked place or a date after today.
    { key: "weather" },
    // After the places, the order of a place's page: what was recorded, the
    // notes, then the files.
    { key: "attributes" },
    { key: "notes" },
    { key: "photos" },
    { key: "routes" },
  ],
  copy: {
    places: t`Places`,
    gauge: t`River gauge`,
    weather: WEATHER.title,
    weatherShow: t`Show the weather that day`,
    photos: TRIP_FORM.copy.photos,
    routes: TRIP_FORM.copy.routes,
    notes: TRIP_FORM.copy.notes,
    attributes: TRIP_FORM.copy.attributes,

    noType: t`No type`,
    // An empty slot gets a short label, not a lesson (UX §11).
    placesEmpty: t`No places linked.`,
    photosEmpty: t`No photos yet.`,
    routesEmpty: t`No routes yet.`,
    notesEmpty: t`No notes yet.`,
  },
} as const satisfies ScreenContract;
