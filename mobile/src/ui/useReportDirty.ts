import { useEffect } from "react";

/**
 * A form that holds its own draft tells its sheet when there is something typed
 * to lose, so the sheet can pass `discard` (`BottomSheet`). It reports clean
 * when it unmounts, so a sheet that swaps the form out never stays guarded.
 */
export function useReportDirty(
  dirty: boolean,
  report: ((dirty: boolean) => void) | undefined,
) {
  useEffect(() => {
    report?.(dirty);
    return () => report?.(false);
  }, [dirty, report]);
}
