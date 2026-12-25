// The tab bar stays up under the point picker, and a press on it would pop the
// stack that holds the hidden form (More pops on blur, any tab on a second
// press), losing what was typed with no confirm. So AppShell refuses it.
import { t } from "@logjam/shared";

type NavState = {
  index?: number;
  routes: readonly { name?: string; state?: object }[];
};

const focused = (state: NavState) => state.routes[state.index ?? 0];

/** Whether the focused tab's top page is a `*PickPoint` route. */
export function onPointPicker(tabs: NavState): boolean {
  const stack = focused(tabs)?.state as NavState | undefined;
  return !!stack && !!focused(stack)?.name?.endsWith("PickPoint");
}

export const FINISH_PICK_FIRST = t`Use a point or cancel before leaving the map.`;

const blockedListeners = new Set<() => void>();

/** Subscribe to a refused tab press: BackgroundToast, the only consumer. */
export function onPickLeaveBlocked(listener: () => void): () => void {
  blockedListeners.add(listener);
  return () => blockedListeners.delete(listener);
}

export function announcePickLeaveBlocked(): void {
  for (const listener of blockedListeners) listener();
}
