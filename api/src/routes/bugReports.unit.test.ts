// POST /bug-reports says a report went only when GitHub or the email provider
// took it. That it refuses an unauthenticated call is routeAuth.unit.test.ts.
//
// Mutations that turn each red: drop `bugReportLimiter` from the route (the
// middleware test); answer 204 whatever sendEmail returned (the 503 test); put
// `what` into the logger call (the log test); send the email even when GitHub
// took it (the first test).
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../services/prisma", () => ({ default: {} }));
vi.mock("../lib/resolveUser", () => ({
  resolveUser: vi.fn().mockResolvedValue({ id: "r-1", username: "alice" }),
}));
const createBugReportIssue = vi.fn();
vi.mock("../services/bugReportIssue", () => ({ createBugReportIssue }));
const sendEmail = vi.fn();
vi.mock("../services/email", () => ({ sendEmail }));
const env: { SUPPORT_EMAIL?: string } = {};
vi.mock("../lib/env", () => ({ getEnv: () => env }));
const info = vi.fn();
vi.mock("../lib/logger", () => ({ logger: { info, warn: vi.fn() } }));

const { default: router } = await import("./bugReports");
const { bugReportLimiter } = await import("../middleware/rateLimit");
const { requireAuth } = await import("../middleware/auth");

type Handler = (req: unknown, res: unknown) => Promise<void>;
const route = (
  router.stack as { route?: { stack: { handle: Handler }[] } }[]
)[0].route!;
const handle = route.stack[route.stack.length - 1].handle;

const res = { status: vi.fn(), send: vi.fn() };
const post = (body: object) =>
  handle({ user: { sub: "s" }, body }, res).catch((err: unknown) => err);

const report = {
  surface: "web",
  what: "Hidden Slot <b>vanished</b>",
  steps: "Open Hidden Slot",
  version: "Firefox 140",
};

beforeEach(() => {
  vi.clearAllMocks();
  res.status.mockReturnValue(res);
  createBugReportIssue.mockResolvedValue(true);
  sendEmail.mockResolvedValue(true);
  env.SUPPORT_EMAIL = "support@example.test";
});

describe("POST /bug-reports", () => {
  it("runs requireAuth, then its limiter, before the handler", () => {
    expect(route.stack.slice(0, 2).map((layer) => layer.handle)).toEqual([
      requireAuth,
      bugReportLimiter,
    ]);
  });

  it("files an issue, sends no email and answers 204", async () => {
    await post(report);
    expect(createBugReportIssue).toHaveBeenCalledOnce();
    expect(createBugReportIssue.mock.calls[0][0].body).toContain(report.steps);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(204);
  });

  it("emails the report, escaped, when GitHub did not take it", async () => {
    createBugReportIssue.mockResolvedValue(false);
    await post(report);
    const sent = sendEmail.mock.calls[0][0];
    expect(sent.to).toBe("support@example.test");
    expect(sent.text).toContain(report.what);
    expect(sent.html).toContain("&lt;b&gt;vanished");
    expect(res.status).toHaveBeenCalledWith(204);
  });

  it("answers 503 when neither took it", async () => {
    createBugReportIssue.mockResolvedValue(false);
    sendEmail.mockResolvedValue(false);
    expect(await post(report)).toMatchObject({ statusCode: 503 });
    expect(res.status).not.toHaveBeenCalled();
  });

  it.each([
    ["no surface", { surface: "api" }, 400],
    ["nothing said", { what: "  " }, 400],
    ["steps that are not text", { steps: 4 }, 400],
    ["too much said", { what: "x".repeat(4001) }, 413],
    ["no version", { version: undefined }, 400],
  ])("refuses %s", async (_, change, statusCode) => {
    expect(await post({ ...report, ...change })).toMatchObject({ statusCode });
    expect(createBugReportIssue).not.toHaveBeenCalled();
  });

  it("logs where it went and nothing of what it says", async () => {
    await post(report);
    expect(info.mock.calls).toEqual([
      [{ surface: "web", via: "github" }, "bug_report_sent"],
    ]);
  });
});
