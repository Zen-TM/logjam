import { useEffect } from "react";

// How many forms hold unsaved work. The one listener asks the browser's own
// "Leave site?" prompt while any does: Back off the site, reload and closing
// the tab all lose that work. Guards: frontend/e2e/leaveGuard.spec.ts for both
// callers, the dialogs' (`Dialog`) and the route draft's (`App`), and
// leaveGuard.test.tsx for the count.
let holding = 0;

const onBeforeUnload = (event: BeforeUnloadEvent) => {
  event.preventDefault();
  // Older browsers (Safari 17 included) ask only when this is set.
  event.returnValue = "";
};

/** True while this form holds work: the same signal as its discard confirm. */
export function useLeaveGuard(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    if (holding++ === 0)
      window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      if (--holding === 0)
        window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [dirty]);
}
