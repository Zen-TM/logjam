import { formatMinutes } from "../format";
import type { SavedCategory } from "./savedKeys";

/**
 * Whether the running-GeoPDF-import card belongs on this filter. Only the
 * GeoPDF tab: "All" and the other tabs list what is on the device, and the
 * import is not there yet (the Regions download cards follow the same rule).
 */
export function showsGeoPdfRunCard(filter: SavedCategory | "all"): boolean {
  return filter === "geoPdf";
}

/**
 * The running import's card subtitle: phase, percentage, and the estimate as
 * soon as planning knows it (a GeoPDF import is minutes of rendering).
 */
export function geoPdfRunSubtitle(
  phaseLabel: string,
  run: { fraction?: number | null; estimate?: { seconds: number } | null },
): string {
  return [
    phaseLabel,
    run.fraction != null ? `${Math.round(run.fraction * 100)}%` : null,
    run.estimate ? formatMinutes(run.estimate.seconds) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}
