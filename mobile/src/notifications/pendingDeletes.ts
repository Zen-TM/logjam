// A swiped-away notification is hidden, not deleted, until its Undo toast has
// gone: Undo is then only un-hiding, and nothing has reached the cache or the
// outbox to take back. The store outlives the screen on purpose: a toast whose
// screen has gone still shows and still ends (`toastStore.test.ts`), so the
// ending, not an unmount, is what commits.
//
// Guard: pendingDeletes.test.ts.

export type PendingDeletes = ReturnType<typeof createPendingDeletes>;

export function createPendingDeletes(commit: (ids: string[]) => Promise<void>) {
  let next = 1;
  const tickets = new Map<number, string[]>();
  // Settling: still hidden, no longer undoable, and `clear` waits for them.
  const committing = new Map<number, Promise<void>>();
  let hidden: ReadonlySet<string> = new Set();
  const listeners = new Set<() => void>();
  const changed = () => {
    hidden = new Set([...tickets.values()].flat());
    for (const listener of listeners) listener();
  };

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** The ids to leave out of the list: one stable set between changes. */
    hidden: () => hidden,
    /** Hide these; the ticket is what Undo or the toast's end names. */
    hide(ids: string[]): number {
      const ticket = next++;
      tickets.set(ticket, ids);
      changed();
      return ticket;
    },
    /** Undo: the rows come back and nothing was ever sent. */
    undo(ticket: number) {
      if (!committing.has(ticket) && tickets.delete(ticket)) changed();
    },
    /**
     * The Undo window closed: delete for real. The rows stay hidden until the
     * commit has landed, so they do not flash back; a failed commit un-hides
     * them (the cache still holds them) and rejects for the caller to say so.
     * A ticket already undone does nothing.
     */
    async settle(ticket: number): Promise<void> {
      const ids = tickets.get(ticket);
      if (!ids || committing.has(ticket)) return;
      const run = commit(ids);
      committing.set(
        ticket,
        run.catch(() => {}),
      );
      try {
        await run;
      } finally {
        committing.delete(ticket);
        tickets.delete(ticket);
        changed();
      }
    },
    /**
     * Sign-out or an account switch: forget every ticket, so a swipe of the
     * departing account's never settles into the next one's outbox, and wait
     * for a commit already running (`wipeLocalData.ts`, ADR 0006).
     */
    async clear(): Promise<void> {
      tickets.clear();
      changed();
      await Promise.all(committing.values());
    },
  };
}
