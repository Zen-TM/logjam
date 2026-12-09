// Logjam GPS only, bar `tripPlansMoreSubtitle` (the More hub, both clients): a plan kept on the phone and read without signal
// (mobile/DESIGN.md §8). Logjam Web is used at home and reads a plan live, so it has no copy to
// age, mark changed or download (shared/DESIGN.md §14).
import type { DateOnly, TripPlanSummary } from "../tripPlans.js";
import {
  sortTripPlans,
  tripPlanBucket,
  tripPlanDatesLabel,
  tripPlanIsDated,
  tripPlansBadgeCount,
  TRIP_PLANS_LIST,
} from "./plans.js";
import { t } from "../i18n.js";

export const TRIP_PLAN_OFFLINE = {
  downloaded: t`Downloaded`,
  changed: t`Changed since you downloaded it`,
  notDownloaded: t`Not downloaded yet. Open it once with signal to read it here.`,
  // The plan went while this phone held it, or a stale row or push opened it.
  gone: t`You're no longer in this plan, or it was deleted.`,
  noPlansOffline: t`Open Plans once with signal to read them here.`,
  download: t`Download for the trip`,
  downloading: t`Downloading the plan's files…`,
  downloadFailed: t`Couldn't download the plan's files.`,
  downloadDone: t`Downloaded for the trip.`,
  // It runs only while Logjam GPS is on screen (ADR 0013).
  downloadKeepOpen: t`Keep Logjam GPS open until it finishes.`,
  // Map data is the offline-map save, framed on the plan's items.
  downloadMap: t`Save an offline map of this area`,
  // Once a saved offline map holds the plan's whole area.
  mapDownloaded: t`Offline map saved`,
} as const;

/**
 * The More hub's Plans row, both clients: the soonest dated plan still ahead
 * (or under way), "Wollangambe trip · Sun 8 Nov"; "Nothing planned" with none,
 * as in the Plans hero (`tripPlansHeroTitle`), which an undated plan does not
 * count for either; nothing while an invite waits (its badge says so). Live
 * state, never a count (shared/DESIGN.md §9).
 */
export function tripPlansMoreSubtitle(
  plans: readonly TripPlanSummary[],
  today: DateOnly,
): string | undefined {
  // What waits on the caller is the row's badge, never its subtitle
  // (shared/DESIGN.md §9).
  if (tripPlansBadgeCount(plans) > 0) return undefined;
  const [next] = sortTripPlans(
    plans.filter(
      (plan) =>
        plan.status === "active" &&
        tripPlanIsDated(plan) &&
        tripPlanBucket(plan, today) === "upcoming",
    ),
    "upcoming",
  );
  if (!next) return TRIP_PLANS_LIST.copy.nothingPlanned;
  // The year follows `today`, not the wall clock, so the row and its test
  // agree on a given day.
  const dates = tripPlanDatesLabel(
    next.startDate,
    next.endDate,
    Number(today.slice(0, 4)),
  );
  return t`${next.name} · ${dates}`;
}
