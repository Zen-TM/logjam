import { beforeEach, describe, expect, it, vi } from "vitest";

const lockPair = vi.hoisted(() => vi.fn());
vi.mock("./blocks", () => ({ lockPair }));
vi.mock("../services/prisma", () => ({ default: {} }));

import { holdFriends } from "./friendRecipients";
import { say } from "@logjam/shared";

const tx = (friends: Array<[string, string]>) =>
  ({
    friendship: {
      findMany: vi.fn(async () =>
        friends.map(([requesterId, addresseeId]) => ({
          requesterId,
          addresseeId,
        })),
      ),
    },
  }) as never;

beforeEach(() => lockPair.mockReset());

// The create paths of a share and a file send hold this check inside their
// transaction, so a block that committed after the route's first read is seen
// (the race itself needs two connections, so it is not run here).
describe("holdFriends", () => {
  // Mutation: drop the `lockPair` loop: a block committing a moment later no
  // longer waits for the insert.
  it("locks each pair in id order before it reads", async () => {
    await holdFriends(
      tx([
        ["me", "b"],
        ["c", "me"],
      ]),
      "me",
      ["c", "b"],
      say`You can only share with friends.`,
    );
    expect(lockPair.mock.calls.map((call) => call[2])).toEqual(["b", "c"]);
  });

  // Mutation: return before the friendship read, or compare against the ids
  // read outside the transaction: a share lands after a block.
  it("refuses with a 403 when the friendship is gone by the time it reads", async () => {
    await expect(
      holdFriends(
        tx([["me", "b"]]),
        "me",
        ["b", "c"],
        say`You can only share with friends.`,
      ),
    ).rejects.toMatchObject({ statusCode: 403 });
  });
});
