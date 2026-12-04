import { describe, expect, it, vi } from "vitest";
import { createPendingDeletes } from "./pendingDeletes";

const setup = () => {
  const commit = vi.fn(async (_ids: string[]) => {});
  return { commit, store: createPendingDeletes(commit) };
};

describe("pending notification deletes", () => {
  // Mutation: commit inside `hide`, and a swipe is already sent when Undo runs.
  it("hides on a swipe and sends nothing", () => {
    const { commit, store } = setup();
    store.hide(["a", "b"]);
    expect([...store.hidden()].sort()).toEqual(["a", "b"]);
    expect(commit).not.toHaveBeenCalled();
  });

  // Mutation: drop the `tickets.delete` in `undo`, and the row stays hidden
  // and the toast's end deletes it anyway.
  it("Undo brings the rows back and nothing is ever committed", async () => {
    const { commit, store } = setup();
    const ticket = store.hide(["a"]);
    store.undo(ticket);
    expect(store.hidden().size).toBe(0);
    await store.settle(ticket);
    expect(commit).not.toHaveBeenCalled();
  });

  // Mutation: have `settle` skip the commit, and a swipe deletes nothing.
  it("commits when the toast ends, and un-hides once it has landed", async () => {
    const { commit, store } = setup();
    const ticket = store.hide(["a"]);
    let release = () => {};
    commit.mockImplementationOnce(
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    const done = store.settle(ticket);
    expect(commit).toHaveBeenCalledWith(["a"]);
    expect(store.hidden().has("a")).toBe(true);
    release();
    await done;
    expect(store.hidden().size).toBe(0);
  });

  // Mutation: key by row instead of by ticket, and undoing the first toast
  // brings back the row the second one still owns.
  it("keeps each swipe's ticket apart", async () => {
    const { commit, store } = setup();
    const first = store.hide(["a"]);
    const second = store.hide(["b"]);
    store.undo(first);
    expect([...store.hidden()]).toEqual(["b"]);
    await store.settle(second);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit).toHaveBeenCalledWith(["b"]);
  });

  // Mutation: drop the `finally`, and a failed delete leaves the row hidden
  // with nothing queued to remove it.
  it("brings the rows back when the commit fails, and says so", async () => {
    const { commit, store } = setup();
    commit.mockRejectedValueOnce(new Error("disk"));
    const ticket = store.hide(["a"]);
    await expect(store.settle(ticket)).rejects.toThrow("disk");
    expect(store.hidden().size).toBe(0);
  });

  it("tells a listener on every change, with a stable set between", () => {
    const { store } = setup();
    const listener = vi.fn();
    store.subscribe(listener);
    const before = store.hidden();
    expect(store.hidden()).toBe(before);
    const ticket = store.hide(["a"]);
    store.undo(ticket);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  // Mutation: let `undo` delete a ticket that is committing, and the row
  // flashes back into the list although its delete is already on its way.
  it("cannot be undone, or committed twice, once it is committing", async () => {
    const { commit, store } = setup();
    const ticket = store.hide(["a"]);
    let release = () => {};
    commit.mockImplementationOnce(
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    const first = store.settle(ticket);
    store.undo(ticket);
    await store.settle(ticket);
    expect(store.hidden().has("a")).toBe(true);
    expect(commit).toHaveBeenCalledTimes(1);
    release();
    await first;
    expect(store.hidden().size).toBe(0);
  });

  // Mutation: drop `tickets.clear()` in `clear`, and a swipe made by the
  // account that signed out is committed into the next account's outbox.
  it("forgets every ticket on a wipe, and waits for one in flight", async () => {
    const { commit, store } = setup();
    const gone = store.hide(["a"]);
    const flying = store.hide(["b"]);
    let release = () => {};
    commit.mockImplementationOnce(
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    const settled = store.settle(flying);
    let cleared = false;
    const wipe = store.clear().then(() => (cleared = true));
    await Promise.resolve();
    expect(cleared).toBe(false);
    release();
    await Promise.all([wipe, settled]);
    await store.settle(gone);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(store.hidden().size).toBe(0);
  });
});
