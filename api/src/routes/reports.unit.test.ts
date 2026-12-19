// POST /reports sends one email and says so only when it went. The checks on
// who may be reported for what are integration (src/__tests__/reports.test.ts).
//
// Mutations that turn each red: drop `reportLimiter` from the route (the
// middleware test); answer 204 whatever sendEmail returned, or with no
// SUPPORT_EMAIL (the two 503 tests); put the note into the logger call (the
// log test); address the email with a literal instead of SUPPORT_EMAIL (the
// recipient test).
import { beforeEach, describe, expect, it, vi } from "vitest";

const findUser = vi.fn();
vi.mock("../services/prisma", () => ({
  default: { user: { findUnique: findUser } },
}));
vi.mock("../lib/resolveUser", () => ({
  resolveUser: vi.fn().mockResolvedValue({ id: "r-1", username: "alice" }),
}));
const requireReportableItem = vi.fn();
vi.mock("../lib/reportItem", () => ({ requireReportableItem }));
const sendEmail = vi.fn();
vi.mock("../services/email", () => ({ sendEmail }));
const env: { SUPPORT_EMAIL?: string } = {};
vi.mock("../lib/env", () => ({ getEnv: () => env }));
const info = vi.fn();
vi.mock("../lib/logger", () => ({ logger: { info, warn: vi.fn() } }));

const { default: router } = await import("./reports");
const { reportLimiter } = await import("../middleware/rateLimit");
const { requireAuth } = await import("../middleware/auth");

type Handler = (req: unknown, res: unknown) => Promise<void>;
const route = (
  router.stack as { route?: { stack: { handle: Handler }[] } }[]
)[0].route!;
const handle = route.stack[route.stack.length - 1].handle;

const res = { status: vi.fn(), send: vi.fn() };
const post = (body: object) =>
  handle({ user: { sub: "s" }, body }, res).catch((err: unknown) => err);

beforeEach(() => {
  vi.clearAllMocks();
  res.status.mockReturnValue(res);
  findUser.mockResolvedValue({ id: "u-2", username: "bob" });
  sendEmail.mockResolvedValue(true);
  requireReportableItem.mockResolvedValue(undefined);
  env.SUPPORT_EMAIL = "support@example.test";
});

describe("POST /reports", () => {
  it("runs requireAuth, then the report limiter, before the handler", () => {
    expect(route.stack.slice(0, 2).map((layer) => layer.handle)).toEqual([
      requireAuth,
      reportLimiter,
    ]);
  });

  it("emails the configured address and answers 204", async () => {
    await post({
      userId: "u-2",
      item: { type: "place", id: "p-1" },
      note: "Rude.",
    });
    expect(sendEmail).toHaveBeenCalledOnce();
    const sent = sendEmail.mock.calls[0][0];
    expect(sent.to).toBe("support@example.test");
    expect(sent.text).toContain("Reporter: alice (r-1)");
    expect(sent.text).toContain("Reported: bob (u-2)");
    expect(sent.text).toContain("Item: place p-1");
    expect(sent.text).toContain("Note: Rude.");
    expect(requireReportableItem).toHaveBeenCalledWith("r-1", "u-2", {
      type: "place",
      id: "p-1",
    });
    expect(res.status).toHaveBeenCalledWith(204);
  });

  it("answers 503, not 204, with no recipient configured", async () => {
    env.SUPPORT_EMAIL = undefined;
    expect(await post({ userId: "u-2" })).toMatchObject({ statusCode: 503 });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("answers 503, not 204, when the provider did not take the email", async () => {
    sendEmail.mockResolvedValue(false);
    expect(await post({ userId: "u-2" })).toMatchObject({ statusCode: 503 });
    expect(res.status).not.toHaveBeenCalled();
  });

  it("sends nothing for an item the reporter cannot see", async () => {
    requireReportableItem.mockRejectedValue(
      Object.assign(new Error("hidden"), { statusCode: 404 }),
    );
    expect(
      await post({ userId: "u-2", item: { type: "place", id: "p-1" } }),
    ).toMatchObject({ statusCode: 404 });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("logs the kind of item and never the note, the names or the ids", async () => {
    await post({
      userId: "u-2",
      item: { type: "photo", id: "m-7" },
      note: "Secret grievance",
    });
    const logged = JSON.stringify(info.mock.calls);
    expect(logged).toContain("photo");
    for (const word of ["Secret grievance", "bob", "alice", "u-2", "m-7"])
      expect(logged).not.toContain(word);
  });
});
