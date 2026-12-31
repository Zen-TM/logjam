// The place in focus: the last one the user picked, whose pin the map rings and
// whose points stand out (shared `focusedPoints`). It outlives the page or sheet
// that picked it, and is set from every stack that opens a place, so it lives
// outside React.
//
// PRIVACY: a place id held in memory only: never stored, logged or sent. The
// sign-out wipe drops it (`offline/wipeLocalData.ts`).
import { useSyncExternalStore } from "react";

let focused: string | null = null;
const listeners = new Set<() => void>();

export const readFocusedPlace = (): string | null => focused;

export function setFocusedPlace(id: string | null): void {
  if (id === focused) return;
  focused = id;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const useFocusedPlace = (): string | null =>
  useSyncExternalStore(subscribe, readFocusedPlace);
