import { createContext, useContext } from "react";
import type { TripPlanPageView } from "@logjam/shared";

/** What "Show on map" fits the map to: a place, a way's extent, or the open
 *  plan (whose bounds App holds, with the plan drawn), and the view its page
 *  was on, which Back returns to. */
export type ShowOnMapTarget =
  | { kind: "place"; latitude: number; longitude: number }
  | { kind: "bounds"; bounds: [number, number, number, number] }
  | { kind: "plan"; view: TripPlanPageView };

/**
 * Closes the open page to the Map, fitted to the target; Back returns to the
 * page. Provided by App at phone width only, where a page covers the map: on a
 * desk the map sits beside the page and there is nothing to show, so it is
 * `null` and the verb is absent (`coversMap` in `@logjam/shared`).
 */
export const ShowOnMapContext = createContext<
  ((target: ShowOnMapTarget) => void) | null
>(null);

export const useShowOnMap = () => useContext(ShowOnMapContext);
