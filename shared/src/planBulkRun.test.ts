import { describe, expect, it, vi } from "vitest";
import { runPlanBulkSteps, type PlanBulkApi } from "./planBulkRun.js";

describe("runPlanBulkSteps", () => {
  const api = (over: Partial<PlanBulkApi> = {}): PlanBulkApi => ({
    deletePlanItem: vi.fn(async () => {}),
    savePlanItem: vi.fn(async () => ({})),
    deleteForm: vi.fn(async () => {}),
    approveMember: vi.fn(async () => {}),
    setMemberRole: vi.fn(async () => {}),
    removeMember: vi.fn(async () => {}),
    ...over,
  });
  const forms = ["a", "b", "c"].map((id) => ({
    kind: "deleteForm" as const,
    id,
  }));

  // Mutation: stop at the first failure, or count it as done.
  it("carries on past a failure and names it", async () => {
    const result = await runPlanBulkSteps(
      "p",
      forms,
      api({
        deleteForm: async (_plan, id) => {
          if (id === "b") throw new Error("nope");
        },
      }),
    );
    expect(result.failedIds).toEqual(["b"]);
    expect(result.tone).toBe("error");
    expect(result.message).toBe(
      "Deleted 2 forms. 1 didn't go through. Couldn't delete the form.",
    );
  });

  // Mutation: Promise.all the steps.
  it("runs one write at a time", async () => {
    let running = 0;
    let most = 0;
    await runPlanBulkSteps(
      "p",
      forms,
      api({
        deleteForm: async () => {
          most = Math.max(most, ++running);
          await Promise.resolve();
          running--;
        },
      }),
    );
    expect(most).toBe(1);
  });

  // Mutation: pass `deleteFiles` whatever the status, or never.
  it("deletes files only of people who were going", async () => {
    const calls = api();
    await runPlanBulkSteps(
      "p",
      [
        { kind: "remove", id: "bob", status: "active" },
        { kind: "remove", id: "inv", status: "invited" },
      ],
      calls,
      true,
    );
    expect(vi.mocked(calls.removeMember).mock.calls).toEqual([
      ["p", "bob", "active", true],
      ["p", "inv", "invited", false],
    ]);
  });

  // Mutation: drop the tally, and photos left behind go unsaid.
  it("says how many photos did not come with the copies", async () => {
    const result = await runPlanBulkSteps(
      "p",
      [
        { kind: "saveItem", id: "a", item: "place" },
        { kind: "saveItem", id: "b", item: "place" },
      ],
      api({ savePlanItem: async () => ({ mediaSkipped: 2 }) }),
    );
    expect(result.message).toBe(
      "Saved 2 copies. 4 photos and files couldn't be copied.",
    );
    expect(result.tone).toBe("error");
    expect(result.failedIds).toEqual([]);
  });
});
